"""Fail-closed, read-only check of the config and every layer in a Docker save."""

import argparse
import hashlib
import json
import re
import sys
import tarfile
from pathlib import PurePosixPath


class AuditError(Exception):
    pass


RULES = {
    "private key": rb"-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----[\r\n]+[a-zA-Z0-9+/=]{32}",
    "GitHub credential": rb"(?:gh[pousr]_[a-zA-Z0-9]{36,255}|github_pat_[a-zA-Z0-9_]{40,255})",
    "Supabase secret": rb"sb_secret_[a-zA-Z0-9_-]{20,128}",
    "cloud access key": rb"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b",
    "live payment credential": rb"(?:sk|rk)_live_[a-zA-Z0-9]{16,128}",
    "database URI with credentials": rb"postgres(?:ql)?://[^\s/:@]{1,96}:[^\s/@]{1,192}@[a-zA-Z0-9.-]{1,128}",
}
PATTERNS = {name: re.compile(pattern) for name, pattern in RULES.items()}
SENSITIVE_NAMES = re.compile(
    r"^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.ssh|\.aws|\.vercel|credentials(?:\..*)?|secrets(?:\..*)?)$"
    r"|\.(?:key|p12|pfx|dump|backup|dpapi)$", re.IGNORECASE
)
SENSITIVE_ENV = re.compile(r"DATABASE_URL|PGPASSWORD|SECRET|TOKEN|PASSWORD|CREDENTIAL|PRIVATE_KEY|SUPABASE", re.IGNORECASE)
# Debian libgnutls30 3.7.9-2+deb12u7 (amd64) embeds six published GnuTLS
# crypto-selftests-pk.c vectors. Exempt only the known binary at its expected path.
PUBLIC_TEST_FILE = "usr/lib/x86_64-linux-gnu/libgnutls.so.30.34.3"
PUBLIC_TEST_FILE_SIZE = 2209528
PUBLIC_TEST_FILE_SHA256 = "779b25d20249988bea2c1aa6bbeb218f5ae7ea8a9d30ce4f54ea37372965cc4b"


def audit_bytes(data, *, public_test_vectors=False):
    for name, pattern in PATTERNS.items():
        if name == "private key" and public_test_vectors:
            continue
        if pattern.search(data):
            raise AuditError(f"Potential {name} detected")


def audit_config(raw, revision=None, target=None):
    audit_bytes(raw)
    image = json.loads(raw)
    config = image["config"]
    if any(SENSITIVE_ENV.search(entry.partition("=")[0]) for entry in config.get("Env") or []):
        raise AuditError("Unexpected credential-related runtime environment key")
    if revision is not None:
        labels = config["Labels"]
        if (
            image.get("os") != "linux"
            or image.get("architecture") != "amd64"
            or labels.get("org.opencontainers.image.source") != "https://github.com/jana-salman/UniTrack"
            or labels.get("org.opencontainers.image.revision") != revision
            or labels.get("org.opencontainers.image.title") != f"UniTrack {target}"
        ):
            raise AuditError("Saved image metadata does not match the reviewed build")


def audit_layer(stream):
    with tarfile.open(fileobj=stream, mode="r|*") as layer:
        for member in layer:
            paths = (member.name, member.linkname)
            # The pinned official Node image ships this empty npm config.
            empty_bundled_npm_config = (
                member.isfile()
                and member.size == 0
                and not member.linkname
                and member.name.removeprefix("./") == "usr/local/lib/node_modules/npm/.npmrc"
            )
            if not empty_bundled_npm_config and any(
                SENSITIVE_NAMES.search(part) for path in paths for part in PurePosixPath(path).parts
            ):
                raise AuditError("Potential credential or backup path detected")
            audit_bytes(json.dumps([paths, member.pax_headers]).encode())
            if member.isfile():
                with layer.extractfile(member) as file:
                    try:
                        if member.name.removeprefix("./") == PUBLIC_TEST_FILE and member.size == PUBLIC_TEST_FILE_SIZE:
                            data = file.read()
                            audit_bytes(data, public_test_vectors=hashlib.sha256(data).hexdigest() == PUBLIC_TEST_FILE_SHA256)
                            continue
                        previous = b""
                        while chunk := file.read(1024 * 1024):
                            data = previous + chunk
                            audit_bytes(data)
                            previous = data[-512:]
                    except AuditError as error:
                        identity = hashlib.sha256(member.name.encode()).hexdigest()[:16]
                        area = "application" if member.name.lstrip("./").startswith("app/") else "base"
                        raise AuditError(f"{error} in {area} file (path fingerprint {identity})") from None


def audit_archive(path, reference, revision, target):
    with tarfile.open(path, mode="r:*") as archive:
        with archive.extractfile("manifest.json") as file:
            records = json.load(file)
        if len(records) != 1 or records[0].get("RepoTags") != [reference]:
            raise AuditError("Docker archive does not identify the exact image to publish")
        record = records[0]
        with archive.extractfile(record["Config"]) as file:
            try:
                audit_config(file.read(), revision, target)
            except AuditError as error:
                raise AuditError(f"Image config: {error}") from None
        if not record["Layers"]:
            raise AuditError("Docker archive contains no layers")
        for index, name in enumerate(record["Layers"], start=1):
            with archive.extractfile(name) as file:
                try:
                    audit_layer(file)
                except AuditError as error:
                    raise AuditError(f"Layer {index}: {error}") from None
        return len(record["Layers"])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive")
    parser.add_argument("reference")
    parser.add_argument("revision")
    parser.add_argument("target")
    args = parser.parse_args()
    try:
        layers = audit_archive(args.archive, args.reference, args.revision, args.target)
    except AuditError as error:
        sys.exit(f"Image audit failed: {error}. Review privately before publishing.")
    except (KeyError, ValueError, TypeError, OSError, EOFError, tarfile.TarError):
        sys.exit("Image audit failed: could not read the complete image archive.")
    print(f"Image audit passed for the config and all {layers} layers.")


if __name__ == "__main__":
    main()
