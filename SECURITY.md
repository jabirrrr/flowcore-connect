# Security

**Report a problem** privately, on the page [Security](https://github.com/jabirrrr/flowcore-connect/security) of this repository. Please don't open a public issue for it.

What this package promises:

- **The key** is sent only to the address in `FLOWCORE_URL`, only over `https` (or on your own computer), and never follows a redirect. It is never written to the log.
- **The key can do little.** It lets an app describe itself to FlowCore. It can't read anything there. You can replace it at any time.
- **Only names are sent.** The list is in the README, and `FLOWCORE_PREVIEW=1` shows the message.
- **Secrets in addresses are hidden.** This goes by their look, so it can miss one. Check the preview if your app has secret addresses. FlowCore checks again.
- **It only reads.** It calls no handler, changes no route and sends nothing that FlowCore asked for.
- **No dependencies,** so nothing else comes along with it.
