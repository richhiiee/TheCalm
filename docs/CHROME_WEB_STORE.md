# Chrome Web Store account setup

The development setup works before you register a store account. During testing, use the [Windows development sync guide](DEVELOPMENT_WINDOWS.md) to update the unpacked extension in Brave. Store registration is for publishing a version that Brave can install and update through the Chrome Web Store.

## Register your developer account

1. Choose the Google account you intend to keep for publishing. Google's registration guide says the developer-account email cannot be changed after creation.
2. Enable [Google 2-Step Verification](https://myaccount.google.com/security/signinoptions/two-step-verification/enroll-welcome). Google requires it before publishing or updating extensions.
3. Open the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole/) and sign in with that account.
4. Accept the developer agreement and policies, then pay the **one-time registration fee shown by Google**. The current registration documentation does not specify a fixed amount, so use the fee displayed in the dashboard.
5. Open **Account**, set your required **Publisher name**, add your contact email, and follow its verification link. Use the account and contact details you want associated with the extension.

Complete sign-in, verification codes, and payment directly on Google's pages. No account password, verification code, payment details, or API key needs to be added to this repository or the extension.

When you can access the developer dashboard with a verified contact email, the account setup is complete. Creating the account does not submit or publish an extension.

## Development updates and store updates

The unpacked extension remains the development version:

- The local sync script copies extension source files into your existing installed folder, preserving backups.
- After a change, click **Reload** for CalmSkip in `brave://extensions`, then reopen the episode. An unpacked extension does not automatically reload when its files change.
- The store account is not used by the sync script. Development updates do not require a store review.

A first store release is a separate workflow:

1. Run the tests and package command from the repository, or download the package artifact from a passing **Checks** run in GitHub Actions. Extract the downloaded artifact and use the contained `thecalm-skip.zip` for the store upload.
2. Prepare the store listing assets, screenshots, description, privacy disclosures, and testing instructions. The existing development ZIP is not proof that those submission requirements are complete.
3. In the dashboard, choose **Add new item**, upload the extension ZIP, complete the listing and privacy fields, and select its distribution visibility.
4. Submit the item for Google's review. After approval and publication, install that store listing in Brave. Approved subsequent store versions can then update through Brave's normal extension updater.

Choose visibility based on who should be able to install:

| Visibility | Who can install |
| --- | --- |
| **Private** | Designated trusted testers. Useful for a restricted test group. |
| **Unlisted** | Anyone who has the listing URL. It does not appear in store search, but the link is not access control. |
| **Public** | Users who find the listing through search or its URL. |

All visibility options still undergo Google's review. Do not expect an unlisted or private submission to appear immediately.

Brave supports installing Chrome Web Store extensions through the listing's **Add to Brave** button. Once the store version is installed, disable the unpacked development copy when using the store version so two copies do not operate on the same player.

## Updating the existing item to 0.2.1

Keep the [existing CalmSkip item](https://chromewebstore.google.com/detail/calmskip/ffikdfibljniiabnkgpihdpdhheammlo) and its installation ID. Version 0.2.1 adds optional tab capture, an offscreen document and native messaging. The Windows helper has a separate installation and update lifecycle.

Before a release, test on physical hardware, verify the built-in [CalmSkip app and icon](SHARING.md#shared-discord-identity) using a consenting test account and review the [permission and data disclosures](store/SUBMISSION.md) and [single-purpose guidance](https://developer.chrome.com/docs/webstore/program-policies/quality-guidelines-faq). Provide a trusted Windows helper download with corresponding source and notices. Update the public privacy policy and verify the actual listing and helper links before referring users to them. A local build or Git push does not change existing store installations.

Use the [Windows build instructions](SHARING.md#build-and-test). Inspect `dist/thecalm-skip.zip` for an extension-only package with `manifest.json` at its root. The separate Windows ZIP includes executables and is for local installation. If releasing a tested revision, use **Package → Upload new package** in the existing item, review the draft and follow the current reviewer instructions. The [Windows helper download](https://github.com/richhiiee/TheCalm/releases/tag/calmskip-v0.2.1) contains the separate store-only installer, documentation and sender source.

## Listing assets and reviewer access

CalmSkip includes the original mint/teal skip icon and the actual extension interface in clearly labeled demonstration screenshots. These assets do not claim that the demonstration video is a playable episode from TheCalm.

Complete the listing with these files from the checkout:

| Dashboard field | File or value |
| --- | --- |
| Name and descriptions | [store/LISTING.md](store/LISTING.md) |
| Store icon | `docs/store/assets/icon-128.png` |
| Screenshots, 1280×800 | Four `screenshot-*.png` files in `docs/store/assets/` |
| Privacy policy URL | `https://github.com/richhiiee/TheCalm/blob/calmskip-v0.2.1/docs/store/PRIVACY.md` |
| Single purpose, permission reasons, data disclosures, review steps | [store/SUBMISSION.md](store/SUBMISSION.md) |
| Visibility | **Public** |

TheCalm’s playable pages require a signed-in session. Enter working reviewer access instructions privately in Google’s **Test instructions** field before submitting. The extension itself has no account; this release has not created or verified a separate TheCalm review account.

Google decides approval and publication timing. A new package needs another review even though the first version is already public.

To resume local development afterward, use the watch command in [the Windows development guide](DEVELOPMENT_WINDOWS.md#upgrading-the-name-to-calmskip). Keep one enabled extension copy when testing the store build.

## Official references

- [Register your developer account](https://developer.chrome.com/docs/webstore/register)
- [Set up your developer account](https://developer.chrome.com/docs/webstore/set-up-account)
- [2-Step Verification requirement](https://developer.chrome.com/docs/webstore/program-policies/two-step-verification)
- [Distribution and visibility](https://developer.chrome.com/docs/webstore/cws-dashboard-distribution)
- [Publish in the Chrome Web Store](https://developer.chrome.com/docs/webstore/publish)
- [Update an existing Chrome Web Store item](https://developer.chrome.com/docs/webstore/update)
- [Brave: adding extensions](https://support.brave.com/hc/en-us/articles/360017909112-How-can-I-add-extensions-to-Brave)

The account requirements were checked against the official documentation on October 28, 2026; the update workflow and public 0.1.5 listing were checked on October 31, 2026. Follow any additional account or verification prompts shown by Google for your circumstances.
