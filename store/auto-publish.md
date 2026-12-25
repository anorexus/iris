# Automatic updates

## Chrome extension

After setup, every push to `main` that changes the extension is sent to the Chrome Web Store by itself. Google still reviews each version. Users get it automatically once it is approved.

If a review is pending, the new version waits. A daily check sends it when the store is free.

### Set up once

Do this after the first version is approved.

1. Open [Google Cloud Console](https://console.cloud.google.com) and create a project, for example `iris-publish`.
2. Search for **Chrome Web Store API** and click **Enable**.
3. Go to **IAM & Admin → Service accounts → Create service account**. Give it no roles.
4. Open the service account, then **Keys → Add key → Create new key → JSON**. A file downloads. Treat it like a password: never commit it or paste it in a chat.
5. In the [Chrome developer dashboard](https://chrome.google.com/webstore/devconsole), open the **Account** section and add the service account's email address.
6. Copy the **publisher ID** (Publisher → Settings) and the **extension ID** (the item's Package tab).
7. In GitHub, open [Settings → Secrets and variables → Actions](https://github.com/anorexus/iris/settings/secrets/actions) and add:

| Tab | Name | Value |
|---|---|---|
| Secrets | `CHROME_SERVICE_ACCOUNT` | Everything in the JSON file |
| Variables | `CHROME_PUBLISHER_ID` | The publisher ID |
| Variables | `CHROME_EXTENSION_ID` | The extension ID. Add this last: it switches publishing on. |

8. Delete the JSON file.
9. Test it: **Actions → Chrome Web Store → Run workflow**. "The extension has not changed" means the sign-in works.

To switch it off, delete the `CHROME_EXTENSION_ID` variable.

### Good to know

- After you change visibility, for example from Unlisted to Public, publish once by hand in the dashboard. The API cannot publish until then.
- If the capture format (`IR_VERSION`) changes, the workflow stops with an error. Publish the Figma plugin first, then upload the extension by hand.

## Figma plugin

Figma has no official way to publish from outside its desktop app. Unofficial tools need your Figma login token, so Iris does not use them.

To publish an update:

1. Push to `main` and wait for the release.
2. Run `git pull --tags`, then `npm run build`. The last line shows the version. If it ends in `-dev`, this is not an unchanged release: do not publish it.
3. In Figma desktop, open **Plugins → Manage plugins**, then choose **Publish new version** for Iris.
4. Put the version in the release notes. The plugin shows it on its first screen.

Users get the new version automatically.
