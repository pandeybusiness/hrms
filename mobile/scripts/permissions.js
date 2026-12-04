// Adds the location permissions the attendance app needs to the generated native projects.
// Runs automatically after `npm run add:android` / `npm run add:ios`.
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');

const manifest = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifest)) {
  let xml = fs.readFileSync(manifest, 'utf8');
  const perms = [
    '<uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />',
    '<uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />',
    '<uses-feature android:name="android.hardware.location.gps" android:required="false" />',
  ].filter((p) => !xml.includes(p));
  if (perms.length) {
    xml = xml.replace('</manifest>', `    ${perms.join('\n    ')}\n</manifest>`);
    fs.writeFileSync(manifest, xml);
    console.log('Android: location permissions added');
  }
}

const plist = path.join(root, 'ios', 'App', 'App', 'Info.plist');
if (fs.existsSync(plist)) {
  let xml = fs.readFileSync(plist, 'utf8');
  if (!xml.includes('NSLocationWhenInUseUsageDescription')) {
    xml = xml.replace(
      /<dict>/,
      '<dict>\n\t<key>NSLocationWhenInUseUsageDescription</key>\n\t<string>Your location is used to verify that you are at the office when you check in or check out.</string>'
    );
    fs.writeFileSync(plist, xml);
    console.log('iOS: location usage description added');
  }
}
