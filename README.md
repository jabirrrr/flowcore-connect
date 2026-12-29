# flowcore-connect

Connects your Express app to FlowCore. It reads the code of your backend and tells FlowCore what it can do: routes, fields, tables, errors and the services it calls. You don't have to describe your app by hand.

**FlowCore** is a web app for building workflows. You put steps such as requests, conditions and waits in order on a page, and FlowCore runs them. If its server stops in the middle, a run goes on from the last saved step.

**You need an account on a FlowCore server.** The code of FlowCore isn't public, so you can't set up a server of your own from this page. Without an account you can still see what this package finds in your code, with [`read --preview`](#by-the-command).

**What it does so far:** this is version 0.1. It reads Express 4 and 5, in JavaScript and TypeScript, and FlowCore shows what it found. FlowCore can't start workflows from your app or call it.

## Set it up

1. In FlowCore, open **Applications**, press **Connect an app** and choose **With one command**. Copy the key that you get.
2. In the folder of your app, run this, with the address of your FlowCore. On Windows, use the Command Prompt: with its usual settings, PowerShell refuses to run `npx`.

   ```sh
   npx flowcore-connect init --url https://your-flowcore.example
   ```

   If the package isn't in your app yet, npm asks whether it may download it. Then the command asks for the key, shows what it will change, and writes it after your yes:

   - `package.json` and its lock file get this package, if it isn't installed yet.
   - `.env` gets the address and the key. `.gitignore` gets a line, unless Git already ignores that file.
   - The start file of your app gets one line at the top: `import 'flowcore-connect/auto';`

   Then it reads your code and sends [what it found](#what-is-sent). The code itself never leaves your computer.

3. Start your app as always.

When you changed your code, run `npx flowcore-connect read`.

When you made a new key in FlowCore, run `npx flowcore-connect init --new-key`. The old one stops working at once.

These files have to be saved as UTF-8. If one isn't, the command says so and writes nothing.

You need Node.js 20.19 or newer. The package has one dependency, `@babel/parser`, which reads the code. An app that runs never loads it. npm also installs three small packages that `@babel/parser` asks for, but nothing here loads them. Installing runs no script.

## By hand

Instead of the line, you can call it yourself, after the last route was added. Do this where the app never calls `listen`, for example on Vercel, and when one process has several Express apps: the line connects only the first one that listens, and says so. Each app needs a key of its own, also when two of them share one folder and one `.env` file. With the same key, each would overwrite what the other said.

```js
import express from 'express';
import { FlowCore } from 'flowcore-connect';

const app = express();
// … your routes …

const flowcore = new FlowCore({ apiKey: process.env.FLOWCORE_API_KEY, environment: 'production' });
await flowcore.connect(app);
```

| Setting       | In the environment or `.env` | Meaning                                                                                                        |
| ------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `apiKey`      | `FLOWCORE_API_KEY`           | The key of this app                                                                                            |
| `url`         | `FLOWCORE_URL`               | Where FlowCore runs. It has to be `https`, except on your own computer                                         |
| `environment` | `FLOWCORE_ENVIRONMENT`       | `production`, `staging` or `development`. Optional: when it is given, a key for another environment is refused |
| `log`         |                              | A function for the few lines it writes, or `false`                                                             |

From your `.env` file, it reads only these three names.

## What is sent

### By the command

See all of it first. This sends nothing:

```sh
npx flowcore-connect read --preview
```

It is this, and nothing else:

- the name and the version of Express in your `package.json`
- each route: method, address, file and line, the name of its function, the names and types of its fields, and the names in its answer
- which tables it reads and changes, which named errors it can answer with, and which servers it calls
- tables with the names of their columns, and the words that a column such as `status` can hold
- errors with their name, status and message, such as `OUT_OF_STOCK`, 409, "Not enough stock"
- what the clock starts, from `vercel.json` and `node-cron`

To find this, it opens no file that begins with a dot, such as `.env`. It also leaves out tests, builds, packages and the browser part of your app. It reads your code as text and runs none of it.

The command does use your `.env`, but only for its own three settings: `init` writes them there, and both commands read them. Nothing else in it is used or sent.

### By your app, when it starts

This also sends nothing:

```sh
FLOWCORE_PREVIEW=1 node server.js
```

On Windows, in the Command Prompt and in PowerShell:

```bat
cmd /c "set FLOWCORE_PREVIEW=1&& node server.js"
```

Or call `flowcore.preview(app)`. It is this, and nothing else:

- the name in your `package.json`
- the versions of Node.js, Express and this package
- the method and address of each route, such as `GET /clients/:id`
- how many routes aren't in that list

Neither of the two sends settings, code, or anything from requests or your database.

What looks like a secret or an email address stays with you:

- **In an address or the path of a file,** that part is sent as `[hidden]`. Some apps have secret addresses such as `/hooks/<random>`.
- **A name,** such as that of a field or a table, is left out.
- **The message of an error** is sent as not known. So is the message of one that is named like a setting, such as `DB_PASSWORD`.

This goes by the look, so it can miss one. Check the preview if your app has any.

## When something goes wrong

Your app isn't affected. `connect` never throws. It takes 5 seconds at most, so an app that waits for it can start that much later. With `flowcore-connect/auto`, nothing waits.

- **FlowCore can't be reached, or is busy:** it tries again after 10 seconds, 1 minute, 10 minutes, and then every hour. This doesn't keep your process alive.
- **FlowCore refuses the message,** for example because the key was replaced: it says why, once, and stops.

## What it can't see

In the code, it can't tell what is only decided while your app runs. It then says that it doesn't know, and doesn't guess. In five backends that somebody wrote for this test without knowing the reader, its first try got every route and every field name right, and 77% of everything together. Those five are in [`samples`](https://github.com/jabirrrr/flowcore-connect/tree/main/samples), and it now knows 99% of them. A backend that is written in yet another way will give less.

- It knows SQL, Prisma, Knex and Mongoose, and checks with Zod, Joi and Yup. With other libraries, it finds the routes, but few tables or fields.
- Other frameworks, such as NestJS and Fastify, can't be read yet.

In your running app:

- Routes that are added later than the server starts to listen, or after `connect` was called.
- Routes whose address is a regular expression, or a router that is mounted at one. They are counted.
- Routes with control characters, characters that nobody can see, or `{{` in their address. They are counted.
- More than 1,000 routes, or 100 KB. The rest is counted, up to 1,000. After 3,000 addresses it stops looking, so that your app starts without a pause.
- An Express app that is mounted inside another one. Express doesn't give it out. It is counted as one.
- With Express 5, routers need the package `router` 2.3 or newer. Express 5.3 has it.

`flowcore-connect/auto` uses a channel that Node.js marks as experimental. The tests run on Node.js 20, 22, 24 and 26. If it is ever missing, call `connect` by hand.

## Work on it

The code and its tests are [on GitHub](https://github.com/jabirrrr/flowcore-connect).

```sh
npm install
npm run check
```

`test/connect.samples.json` and `test/backend.samples.json` hold the messages that both sides know. The same files are in the repository of FlowCore. Change both together.

`samples` holds five small backends. Each `expected.json` was written by reading the code, not with the reader. Don't change one only to make a test pass.

[What changed](https://github.com/jabirrrr/flowcore-connect/blob/main/CHANGELOG.md) · [Security](https://github.com/jabirrrr/flowcore-connect/blob/main/SECURITY.md) · MIT licence
