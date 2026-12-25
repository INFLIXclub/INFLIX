# INFLIX Android release checklist

**Hold production submission.** Starting count 30/37. After six additional checks, 35/37 passed, one failed and one pending. After the local Back and wake fixes, 23 browser tests passed separately. Repeat background, lock and Back on the phone after deployment. Measure time to sync and record any tap needed for sound.

## Physical test results

CPH2585, live.inflix.app 1.0.0, live site on Mac with two participants. Results reported by the tester. Wireless debugging disconnected after network switching.

- [x] Background for 30 seconds. Automatic resync after about 10 seconds, no duplicate.
- [x] Screen lock for 30 seconds. Synced after about 10 seconds. One tap required for sound. Counted as a recovery pass with a usability issue.
- [x] Wi-Fi to mobile data and back. Both transitions passed.
- [x] Offline for 15 seconds. Room identity and permissions preserved.
- [ ] **Failed Android Back.** Open Chat, hide keyboard and swipe inward from the screen edge. Leave room appears instead of dismissing Chat. Local fix now dismisses the top layer first. Awaiting installed-app verification. Retest Chat, World, IZO and dialogs after fixing. Only the main room should ask to leave.
- [x] Relaunched from icon after removal from recents. Account stayed signed in.
- [ ] World pending until deployment. Test discovery, interest request, acceptance and two-way messaging on the installed app with two separate accounts.

## Resolve before release

1. **Privacy and accounts.** Landing links currently point to #privacy without a matching destination found. Publish and link a public [privacy policy](https://support.google.com/googleplay/android-developer/answer/10144311). Map account, chat, uploads, calls, IZO inputs and third-party processing to actual collection, sharing and retention for Data safety. Verify [account deletion](https://support.google.com/googleplay/android-developer/answer/13327111) in the app and through a public web link. No complete deletion flow was found.
2. **Community safety.** Verify terms acceptance before posting, reporting of users and posts, user blocking and moderation handling under [Google’s UGC rules](https://support.google.com/googleplay/android-developer/answer/9876937). Hiding a post and removing a connection leave reporting and blocking unverified. Review IZO against [AI content rules](https://support.google.com/googleplay/android-developer/answer/13985936), including prevention and in-app flagging for covered output. No such flagging control was found.
3. **Play Console and signing.** Confirm developer verification, package ownership and previous uploads for live.inflix.app. Current target SDK is 36, version 1.0.0 (1). Check current Console requirements and unused version code. The configured keystore was absent locally and no AAB was found under android. Locate the existing upload key or follow [Play signing procedures](https://developer.android.com/studio/publish/app-signing) before creating a replacement. Keep keys and passwords outside source control.
4. **Web association.** The Android wrapper opens www.inflix.live. The local assetlinks.json lists one fingerprint for this package. Compare the deployed /.well-known/assetlinks.json with the Play app signing certificate and verify a Play-installed build opens without a browser bar. See [Trusted Web Activity setup](https://developer.chrome.com/docs/android/trusted-web-activity/quick-start/).
5. **Release candidate.** Once ready, sign and validate an AAB, test through internal distribution and repeat the phone checks on the Play-delivered version. Prepare screenshots, icon, feature graphic, descriptions, support contact, reviewer access, content rating, audience, ads and applicable safety declarations. Verify media rights and permissions.
6. **Testing track.** For personal accounts created after November 13, 2023, plan for [at least 12 testers continuously opted in for 14 days](https://support.google.com/googleplay/android-developer/answer/14151465) before applying for production access. Confirm account-specific gates in Console. Review feedback and crash reports before submitting.
