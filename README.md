# CityFix prototype

Static site (HTML + CSS + JS, Leaflet map). Runs in **demo mode**: data lives in the browser's localStorage, so it works with no backend.

## Run
Camera and GPS need HTTPS or localhost.
- Local: `python -m http.server 8000`, open http://localhost:8000
- GitHub Pages: push, then Settings > Pages > Deploy from branch `main` / root.

## Demo logins
citizen@demo.com / demo123 · officer@demo.com / demo123 · authority signup code: `PCMC-2026`

## Moving to Firebase (matches the report)
`app.js` keeps all storage behind `DB.get/set`, `reports()` and the auth submit handler. Replace:
- auth submit handler → `createUserWithEmailAndPassword` / `signInWithEmailAndPassword`; store `role` in `users/{uid}`
- `DB.set('reports')` → `addDoc(collection(db,'reports'))`; photo → Cloud Storage, keep the URL in the document
- duplicate check → query reports where `status != 'Resolved'`, run `haversine` on the results
- enforce roles in Firestore security rules (`request.auth.token` or a `users/{uid}.role` lookup); never trust the client check

Passwords are stored in plain text in demo mode only. Never ship that.
