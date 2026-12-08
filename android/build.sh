#!/usr/bin/env bash
# Builds the Indi HR Android app (APK) with the Android SDK tools – no Gradle needed.
# Needs: Android Studio (bundled JDK) + Android SDK with platforms/android-35 and build-tools 35.0.0.
# Signing key: $KEY_DIR/release.jks (password in $KEY_DIR/pass.txt). It is created on the first run.
# KEEP THAT KEY SAFE: future updates must be signed with the same key or phones refuse to update.
# Output: public/downloads/indi-hr.apk (served at /downloads/indi-hr.apk)
set -euo pipefail
cd "$(dirname "$0")"

SDK="${ANDROID_HOME:-$LOCALAPPDATA/Android/Sdk}"
BT="$SDK/build-tools/35.0.0"
JAR="$SDK/platforms/android-35/android.jar"
JDK="${JDK:-/c/Program Files/Android/Android Studio/jbr}"
KEY_DIR="${KEY_DIR:-$HOME/.indi-hr-android}"
OUT=build

rm -rf "$OUT" && mkdir -p "$OUT/res" "$OUT/gen" "$OUT/classes" "$OUT/dex"

# signing key (first run only)
if [ ! -f "$KEY_DIR/release.jks" ]; then
  mkdir -p "$KEY_DIR"
  head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' > "$KEY_DIR/pass.txt"
  "$JDK/bin/keytool" -genkeypair -keystore "$KEY_DIR/release.jks" -alias indihr -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$(cat "$KEY_DIR/pass.txt")" -keypass "$(cat "$KEY_DIR/pass.txt")" -dname "CN=Indi Education HR, O=Indi Education, C=IN" >/dev/null
  echo "Created signing key in $KEY_DIR – back it up."
fi
PASS="$(cat "$KEY_DIR/pass.txt")"

"$BT/aapt2" compile --dir res -o "$OUT/res.zip"
"$BT/aapt2" link -I "$JAR" --manifest AndroidManifest.xml -o "$OUT/base.apk" --java "$OUT/gen" "$OUT/res.zip" --auto-add-overlay
"$JDK/bin/javac" -nowarn -source 11 -target 11 -encoding UTF-8 -classpath "$JAR" -d "$OUT/classes" $(find src "$OUT/gen" -name '*.java') 2>&1 | grep -v "^warning\|bootstrap" || true
[ -n "$(find "$OUT/classes" -name 'MainActivity.class')" ] || { echo "javac failed"; exit 1; }
"$JDK/bin/java" -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 24 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && "$JDK/bin/jar" uf ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
"$JDK/bin/java" -jar "$BT/lib/apksigner.jar" sign --ks "$KEY_DIR/release.jks" --ks-key-alias indihr --ks-pass "pass:$PASS" --key-pass "pass:$PASS" --out "$OUT/indi-hr.apk" "$OUT/aligned.apk"
"$JDK/bin/java" -jar "$BT/lib/apksigner.jar" verify "$OUT/indi-hr.apk"
mkdir -p ../public/downloads
cp "$OUT/indi-hr.apk" ../public/downloads/indi-hr.apk
ls -l ../public/downloads/indi-hr.apk
