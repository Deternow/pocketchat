"""Create a PocketChat source snapshot using a release allowlist."""
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile

root = Path(__file__).resolve().parents[1]
app_gradle = (root / "app/build.gradle").read_text(encoding="utf-8")
match = re.search(r"\bversionName\s+'(\d+\.\d+\.\d+)'", app_gradle)
if not match:
    raise SystemExit("Missing numeric versionName in app/build.gradle")
version = match.group(1)
output = root / "outputs" / f"pocketchat-{version}-github-source.zip"
exact = (
    ".gitignore", "README.md", "build.gradle", "settings.gradle", "gradle.properties", "gradlew", "package.json",
    "gradle/wrapper/gradle-wrapper.jar", "gradle/wrapper/gradle-wrapper.properties",
    "app/build.gradle", "app/proguard-rules.pro", "app/src/main/AndroidManifest.xml",
    "app/src/main/assets/app.js", "app/src/main/assets/core.js", "app/src/main/assets/index.html", "app/src/main/assets/style.css",
    "scripts/build-preview.cjs", "scripts/package-source.py", "tests/mock-native.js",
)
patterns = (
    "app/src/main/java/cn/local/pocketchat/*.java", "app/src/main/res/*/*.xml",
    "app/src/main/assets/vendor/*.min.js", "app/src/main/assets/vendor/*.min.css",
    "app/src/main/assets/vendor/LICENSE-*.txt", "app/src/main/assets/vendor/fonts/KaTeX_*.woff2",
    "tests/*.test.cjs",
)
files = {root / name for name in exact}
for pattern in patterns:
    matches = list(root.glob(pattern))
    if not matches:
        raise SystemExit(f"No matches: {pattern}")
    files.update(matches)

for file in sorted(files):
    if not file.is_file() or file.is_symlink() or file.resolve() != file or not file.is_relative_to(root):
        raise SystemExit(f"Not a regular project file: {file.relative_to(root)}")

output.parent.mkdir(exist_ok=True)
with ZipFile(output, "w", ZIP_DEFLATED) as archive:
    for file in sorted(files):
        archive.write(file, file.relative_to(root))
print(f"{output} ({len(files)} files, {output.stat().st_size:,} bytes)")
