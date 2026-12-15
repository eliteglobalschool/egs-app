# Elite Global School app

One app with three logins (mobile number + 4-digit PIN): Admin, Teacher, Parent.
Data and logins: Firebase project `elite-global-school-egs`. Hosting: GitHub Pages.

- `index.html`, `app.css`, `app.js` (built from `src/`) – the app
- `firestore.rules` – database security rules (paste into Firebase → Firestore → Rules)
- `build.sh` – rebuilds `app.js` from `src/`

First run: open the app with `?setup` once to create the Director's login.
