#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Darwin arm64' ]] || exit 1
base="$PWD"
root="$base/dist/standalone"
mkdir -p "$root"
if [[ ${SKIP_NEXT:-0} != 1 ]]; then
  (cd ../frontend && PLANPILOT_STANDALONE=1 NEXT_TELEMETRY_DISABLED=1 NEXT_PUBLIC_API_URL=/api/backend API_URL=http://127.0.0.1:38473 node_modules/.bin/next build)
fi
grep -q '127.0.0.1:38473' ../frontend/.next/standalone/.next/routes-manifest.json
CSC_IDENTITY_AUTO_DISCOVERY=false node_modules/.bin/electron-builder --mac dir --arm64 -c.directories.output=dist/standalone -c.appId=com.planpilot.local -c.productName=PlanPilot -c.mac.identity=null
app="$root/mac-arm64/PlanPilot.app"
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$app/Contents/Info.plist"
dest="$app/Contents/Resources/local"
mkdir -p "$dest/api"
# A console-only Node runtime keeps Next.js out of the macOS Dock.
cp -L "$(node -p 'process.execPath')" "$dest/node"
"$dest/node" --version
cp -R ../frontend/.next/standalone "$dest/web"
# Some Next traces include a link back to the source tree. Never follow it
# when repairing nested aliases or signing the self-contained app.
nested="$dest/web/node_modules/node_modules"
if [[ -L "$nested" && "$(readlink "$nested")" == "$base/../frontend/node_modules" ]]; then
  unlink "$nested"
elif [[ -L "$nested" && "$(readlink "$nested")" == "$(cd ../frontend && pwd)/node_modules" ]]; then
  unlink "$nested"
fi
[[ ! -L "$nested" ]]
# Next traces some pnpm aliases one directory below their actual store.
for link in "$dest/web/node_modules/node_modules/"*; do
  if [[ -L "$link" && ! -e "$link" ]]; then
    target=$(readlink "$link")
    [[ "$target" == .pnpm/* && -e "$(dirname "$link")/../$target" ]]
    ln -sfn "../$target" "$link"
  fi
done
cp -R ../frontend/.next/static "$dest/web/.next/"
cp -R ../frontend/public "$dest/web/"
cp -R ../backend/{src,alembic,alembic.ini} "$dest/api/"
mkdir -p "$dest/api/evals"
cp ../backend/evals/{action-changeset-v1,action-runtime-safety-v1,intent-routing-v1,agent_benchmark_v2,production_gate_v1}.json "$dest/api/evals/"
sed -i '' 's|script_location = alembic|script_location = %(here)s/alembic|' "$dest/api/alembic.ini"
cp scripts/standalone/{launch,local_api,workspace_backup}.py "$dest/"
python3 scripts/standalone/bundle_media.py "$dest/media"
py=../backend/.venv/bin/python
version=$("$py" -c 'import sys;print("python%d.%d"%sys.version_info[:2])')
prefix=$("$py" -c 'import sys;print(sys.base_prefix)')
mkdir -p "$dest/python/bin" "$dest/python/lib/$version/site-packages"
cp -L "$prefix/bin/$version" "$dest/python/bin/python"
cp -L "$prefix/lib/lib$version.dylib" "$dest/python/lib/"
rsync -a --exclude '__pycache__' --exclude 'site-packages/' "$prefix/lib/$version/" "$dest/python/lib/$version/"
rsync -a --exclude '__pycache__' --exclude 'direct_url.json' "../backend/.venv/lib/$version/site-packages/" "$dest/python/lib/$version/site-packages/"
find "$dest/api" -name '*.pyc' -delete
archive=embedded-postgres-darwin-arm64-17.10.0-beta.17.tgz
if [[ ! -f "$root/$archive" ]]; then
  (cd "$root" && npm pack @embedded-postgres/darwin-arm64@17.10.0-beta.17 --silent)
fi
echo "41fa2aa47ec3ae7c8692719881c6bdb8376365dd417673b37ffe8281f28f7064  $root/$archive" | shasum -a 256 -c -
tar -xzf "$root/$archive" --strip-components 1 -C "$dest" package/native package/LICENSE.md
(cd "$dest" && node -e 'const fs=require("fs");for(const {source,target} of require("./native/pg-symlinks.json"))fs.symlinkSync(require("path").basename(source),target)')
vec=$(brew --prefix pgvector)
cp "$vec/lib/postgresql@17/vector.dylib" "$dest/native/lib/postgresql/"
cp "$vec/share/postgresql@17/extension/"vector* "$dest/native/share/postgresql/extension/"
cp "$vec/LICENSE" "$dest/pgvector-LICENSE"
cp -L "$(command -v redis-server)" "$dest/redis-server"
cp -L "$(brew --prefix openssl@3)"/lib/lib{crypto,ssl}.3.dylib "$dest/"
for file in "$dest/redis-server" "$dest/libssl.3.dylib"; do
  for lib in libcrypto.3.dylib libssl.3.dylib; do
    install_name_tool -change "$(brew --prefix openssl@3)/lib/$lib" "@loader_path/$lib" "$file"
  done
  codesign --force -s - "$file"
done
"$dest/native/bin/postgres" --version
"$dest/redis-server" --version
"$dest/python/bin/python" -I -B -c 'import sqlalchemy,psycopg,redis,fastapi'
codesign --force --deep -s - "$app"
codesign --verify --deep --strict "$app"
echo "$app"
