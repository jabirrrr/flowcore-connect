# Security

**Report a problem** privately, on the page [Security](https://github.com/jabirrrr/flowcore-connect/security) of this repository. Please don't open a public issue for it.

What this package promises:

- **The key** is sent only to the address in `FLOWCORE_URL`, only over `https` (or on your own computer), and never follows a redirect. It is never written to the log.
- **A proxy can see the key** in one case: when the address is `http://localhost` and Node.js is told to use a proxy (`NODE_USE_ENV_PROXY=1` with `HTTP_PROXY`). The request isn't encrypted then. Add `localhost` to `NO_PROXY`, or use `https`.
- **The key can do little.** It lets an app describe itself to FlowCore. It can't read anything there. You can replace it at any time.
- **Names are sent, and the messages of your named errors, but never code.** The list is in the README. `FLOWCORE_PREVIEW=1` and `npx flowcore-connect read --preview` show all of it.
- **Your code is read as text.** None of it is run, and no link is followed. Files that begin with a dot, such as `.env`, are never opened by the reader.
- **Secrets are left out,** in addresses, names and messages, and so are email addresses. This goes by their look, so it can miss one, most of all a short one. Check the preview if your app has secret addresses. FlowCore checks again.
- **It only reads.** It calls no handler, changes no route and sends nothing that FlowCore asked for.
- **What a server answers is only text.** It reads 64 KB at most, and takes out control characters before it writes a line to your log.
- **The setup command** installs this package if it is missing, which changes `package.json` and its lock file, and writes to `.env`, `.gitignore` and the start file of your app. It does this after your yes. What you type at its questions is never shown, except a `y` or an `n`. Apart from the installation, it never writes a file outside of your app or in `node_modules`, except where `.env` is a link. It stops if Git keeps your `.env`. If Git can't answer, it can't know that, so look yourself.
- **One dependency:** `@babel/parser`, in one fixed version. Only the command loads it, never your running app. `@babel/parser` asks for `@babel/types`, which brings two more. Their versions aren't fixed here, but they are never loaded. None of these packages runs a script when it is installed.
