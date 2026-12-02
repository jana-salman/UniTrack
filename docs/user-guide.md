# UniTrack user guide

Sign in with your authorized university account. The workspace menu shows the actions your role can use in your lab.

| Role | Where to go |
| --- | --- |
| Student | Open **Catalogue** to choose available equipment and a reservation window. Use **My Reservations and Loans** to check bookings, cancel eligible reservations, and see current and past loans. The dashboard shows your reported return problems. |
| Lab Assistant | Use **Dashboard** for pickups, expected returns and overdue loans. Use **Scan** with a QR label or enter the equipment UUID manually. At handover, verify the student's university ID, record pickup conditions, and confirm checkout. At return, check the equipment and components, record damage or missing items, and save. Open **Pending inspections** or **Review equipment inspection** on the completed return. |
| Professor | Use **Catalogue**, **Find equipment**, and **Scan** to identify items and check status. Student reservation controls are role-restricted. |
| Lab Manager | Use **Equipment**, **Kits**, **Categories**, and **Manage roles** to maintain your lab's inventory and authorized roles. |

## Inspection

Open **Resolve inspection** for an eligible same-lab completed return. Add a note and confirm the decision. Clear an item to make it Available if custody and pickup rules allow it. Choose Under Repair, Lost, or record a missing component to keep the item unavailable. Reopen the inspection and confirm recovery of every recorded missing component before clearing a kit.

## Environments and limits

- **Local development** uses [workspace setup](../LOCAL_SETUP.md) and port 3000. Use isolated credentials and disposable data for acceptance. Loans can reconcile overdue equipment in the background at runtime. Starting a stack pointed at a shared database can therefore write even without a browser submission.
- **Hosted Minikube** uses [approved release metadata and the startup runbook](hosted-startup.md) and serves Web on port 4301. Port 4300 is the separate local fallback.
- Restricted equipment requires approval outside self-service reservation. Active custody and pickup constraints can block inspection. Legacy returns without recorded evidence or a verifiable status owner may not appear in the pending queue.
- The [disposable PostgreSQL harness](../database/local-test/README.md) uses synthetic data and does not provide browser sign-in. Full authenticated browser acceptance requires an isolated Auth project and mapped test accounts.
