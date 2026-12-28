# Publishing `browser-vm-detect` to npm

The package is configured for a stable public release:

- `package.json` name: `browser-vm-detect`
- version: `0.1.0`
- `publishConfig`: tag `latest`, access `public`
- runtime dependencies: none

Run every command below from the project folder (the folder containing `package.json`).

## 1. Create and log in to an npm account

Create an account at <https://www.npmjs.com/signup> if you do not have one, then:

```sh
npm login
npm whoami
```

`npm whoami` should print your username. Enable two-factor authentication on npm (preferably at least "Authorization and Publishing"). When npm asks for a one-time password during publishing, enter it at the prompt or pass `--otp=123456`.

## 2. Verify exactly what will be uploaded

```sh
npm test
npm run build:demo
npm pack --dry-run
```

`npm pack --dry-run` should list only `package.json`, `README.md`, `LICENSE`, `weights.json`, `src/`, and `types/`. Tests, tools, `demo.html`, and the ZIP are not part of the published npm package. The runtime dependencies list is empty.

## 3. Publish the stable release

`publishConfig.tag` is `latest`, so a plain publish targets the default `latest` dist-tag:

```sh
npm publish --access public
```

If npm asks for an OTP, enter it. A successful publish prints the package name, version, and tarball details.

## 4. Verify the release

```sh
npm view browser-vm-detect dist-tags
npm view browser-vm-detect version
```

You should see `latest: 0.1.0` and version `0.1.0`. In a new temporary folder, install and import it:

```sh
mkdir try-browser-vm-detect && cd try-browser-vm-detect
npm init -y
npm install browser-vm-detect
node --input-type=module -e "import { score } from 'browser-vm-detect'; console.log(score({}))"
```

## 5. Later releases

1. Bump the version explicitly, for example:

   ```sh
   npm version patch        # 0.1.0 -> 0.1.1
   ```

   This updates `package.json`, creates a commit and a git tag if the folder is a git repository. Also update `VERSION` in `src/index.js`, `version` in `weights.json`, and the version strings in `README.md`, then run `npm run build:demo`.
2. Run `npm test` and `npm pack --dry-run`.
3. Publish with `npm publish --access public`.

If you ever need a prerelease again, bump it with a prerelease version (for example `1.0.0-rc.0`) and publish with `--tag next` so `latest` stays on the stable release.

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
