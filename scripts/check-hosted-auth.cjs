const https = require('node:https');
const fs = require('node:fs');
const origin = process.argv[1];
const key = fs.readFileSync(0, 'utf8');
const request = https.get(new URL('/auth/v1/settings', origin), {
  headers: { apikey: key },
  rejectUnauthorized: true,
  timeout: 5000,
}, response => {
  response.resume();
  if (response.statusCode !== 200) process.exitCode = 1;
});
request.on('timeout', () => request.destroy());
request.on('error', () => { process.exitCode = 1; });
