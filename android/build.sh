#!/bin/sh
# APK sans Gradle.
# ANDROID_JAR=.../android.jar BUILD_TOOLS=.../build-tools/35 KEYSTORE=cle.jks KEYPASS=xxx sh android/build.sh
# La clé de signature ne doit jamais entrer dans le dépôt ; la même clé est exigée pour chaque mise à jour.
set -eu
cd "$(dirname "$0")"
work=$(mktemp -d)
"$BUILD_TOOLS/aapt2" compile --dir res -o "$work/res.zip"
"$BUILD_TOOLS/aapt2" link -I "$ANDROID_JAR" --manifest AndroidManifest.xml -o "$work/base.apk" "$work/res.zip"
javac -d "$work/classes" -classpath "$ANDROID_JAR" --release 11 $(find src -name '*.java')
"$BUILD_TOOLS/d8" --release --min-api 29 --lib "$ANDROID_JAR" --output "$work" $(find "$work/classes" -name '*.class')
(cd "$work" && zip -q base.apk classes.dex)
"$BUILD_TOOLS/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"
"$BUILD_TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass "pass:$KEYPASS" --out ../static/immich-wrapped.apk "$work/aligned.apk"
rm -rf "$work" ../static/immich-wrapped.apk.idsig
"$BUILD_TOOLS/apksigner" verify --print-certs ../static/immich-wrapped.apk | head -2
