# Publishing `browser-vm-detect` to npm

The package is already configured for a public beta:

- `package.json` name: `browser-vm-detect`
- version: `0.1.0-beta.0`
- `publishConfig`: tag `beta`, access `public`
- runtime dependencies: none

Run every command below from the project folder (the folder containing `package.json`).

## 1. Check the package name

```sh
npm view browser-vm-detect
```

- A `404` / "Not Found" means the unscoped name is available.
- If a package is returned, the name is already owned. Publish under your own npm scope instead:
  change `"name"` in `package.json` to `"@your-npm-username/browser-vm-detect"` (must match your npm username or organization), then keep `"access": "public"` in `publishConfig`. Do not publish into a scope you do not own.

## 2. Create and log in to an npm account

Create an account at <https://www.npmjs.com/signup> if you do not have one, then:

```sh
npm login
npm whoami
```

`npm whoami` should print your username. Enable two-factor authentication on npm (preferably at least "Authorization and Publishing"). When npm asks for a one-time password during publishing, enter it at the prompt or pass `--otp=123456`.

## 3. Verify exactly what will be uploaded

```sh
npm test
npm run build:demo
npm pack --dry-run
```

`npm pack --dry-run` should list only `package.json`, `README.md`, `LICENSE`, `weights.json`, `src/`, and `types/`. Tests, tools, `demo.html`, and the ZIP are not part of the published npm package. The runtime dependencies list is empty.

## 4. Publish the beta

The `publishConfig.tag` setting means this publishes under the `beta` dist-tag, not `latest`:

```sh
npm publish --tag beta --access public
```

If npm asks for an OTP, enter it. A successful publish prints the package name, version, and tarball details.

## 5. Verify the release

```sh
npm view browser-vm-detect dist-tags
npm view browser-vm-detect@beta version
```

You should see `beta: 0.1.0-beta.0`. In a new temporary folder, install and import it:

```sh
mkdir try-browser-vm-detect && cd try-browser-vm-detect
npm init -y
npm install browser-vm-detect@beta
node --input-type=module -e "import { score } from 'browser-vm-detect'; console.log(score({}))"
```

## 6. Later beta releases

1. Bump the prerelease version, for example:

   ```sh
   npm version prerelease --preid=beta
   ```

   This moves `0.1.0-beta.0` to `0.1.0-beta.1` and creates a git tag if the folder is a git repository.

2. Run `npm test` and `npm pack --dry-run`.
3. Publish with `npm publish --tag beta --access public`.

## 7. First stable release

When you are ready to leave beta, set the version explicitly and publish to `latest` (the CLI flag overrides `publishConfig.tag`):

```sh
npm version 0.1.0
npm test
npm publish --tag latest --access public
npm view browser-vm-detect dist-tags
```

After that, installs without a tag (`npm install browser-vm-detect`) resolve the stable `latest` release.

## Common errors

| Message | Fix |
| --- | --- |
| `E404` on `npm view` | The name is available; continue. |
| `E409` / "You cannot publish over the previously published versions" | The version already exists. Bump it with `npm version ...`; never reuse a published version. |
| `E403` / "You do not have permission to publish" | The name belongs to someone else, or your login has no access to that scope. Log in as the owner or rename the package. |
| `E402` / payment required | A scoped package is being published privately. Keep `"access": "public"` or pass `--access public`. |
| `ENEEDAUTH` | Run `npm login` and check `npm whoami`. |
| OTP / two-factor prompt | Enter the current authenticator code, or pass `--otp=123456`. |

Never commit your npm token, an `.npmrc` containing a token, or OTPs to this project. Use `npm login` locally and keep 2FA enabled.
