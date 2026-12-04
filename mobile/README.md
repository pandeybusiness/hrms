# HRMS mobile app (Android & iOS)

Employees can use the attendance app in two ways.

## Option 1: Install from the browser (no app store needed)

Open **https://hrms.custin.in/app** on the phone and sign in. Keep "Keep me signed in" ticked. Then install it:

- **Android (Chrome):** tap **Install** on the banner, or use menu ⋮ → **Install app**.
- **iPhone (Safari):** tap **Share ⬆** → **Add to Home Screen**.

The app icon appears on the home screen, and the app opens full-screen. GPS check-in and check-out work on both platforms. When the website is updated, the app updates too.

## Option 2: Play Store / App Store build (Capacitor)

This folder wraps the same `/app` page in a native app.

Requirements:
- Node 18 or newer.
- Android: Android Studio.
- iOS: a Mac with Xcode, plus an Apple Developer account for the App Store.

```bash
cd mobile
npm install
npm run add:android      # creates android/ and adds location permissions
npm run android          # opens Android Studio → Build → Generate Signed Bundle / APK

npm run add:ios          # on a Mac: creates ios/ and adds the location permission text
npm run ios              # opens Xcode → set Team → Product → Archive
```

- The app ID is `in.custin.hrms` and the name is "Custin HRMS". Change them in `capacitor.config.json` before the first `add:*`.
- To replace the default icon, use `npx @capacitor/assets generate` with your logo.
- The app loads `https://hrms.custin.in/app`, so server updates reach the app without a new store release.
