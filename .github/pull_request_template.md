## What and why

<!-- One or two sentences. Link the task or security step (e.g. "Security 2.2"). -->

## Security checklist

- [ ] No secret, key, password or token in the code, the tests or this description
- [ ] New admin action or `/api` route: who may call it is checked on the server (not only hidden in the UI)
- [ ] Customer data: a customer can only read or change their **own** rows
- [ ] Money (prices, discounts, loyalty, refunds): calculated on the server, never trusted from the browser
- [ ] User input in HTML, SQL filters, file names or URLs is validated or escaped
- [ ] Database change: a migration file, and a fresh backup before it runs on the server
- [ ] Server change (`infra/server/*`): it is **not** applied by merging. Copy it on the server, validate, then restart (see the security runbook)
- [ ] New dependency: needed, maintained, and `npm audit` shows no new High or Critical issue

## How it was tested

<!-- What you clicked or ran, and on which address. -->
