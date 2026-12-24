"""Bundle Homebrew FFmpeg, ffprobe and their non-system Mach-O dependencies."""
from pathlib import Path
import shutil
import subprocess
import sys

dest = Path(sys.argv[1])
dest.mkdir(exist_ok=True)
seen = {}
def bundle(source):
    name = source.name
    if name in seen:
        if seen[name] != source.resolve():
            raise RuntimeError(f"Conflicting libraries: {name}")
        return
    seen[name] = source.resolve()
    target = dest / name
    shutil.copy2(source, target)
    target.chmod(0o755)
    changes = []
    for row in subprocess.check_output(["otool", "-L", source], text=True).splitlines()[1:]:
        dep = row.strip().split(" (compatibility")[0]
        if dep.startswith(("/usr/lib/", "/System/Library/")):
            continue
        path = Path(dep)
        if dep.startswith("@"):
            path = source.resolve().parent / path.name
        if path.resolve() == source.resolve():
            changes.extend(["-id", "@loader_path/" + name])
        else:
            bundle(path)
            changes.extend(["-change", dep, "@loader_path/" + path.name])
    if changes:
        subprocess.run(["install_name_tool", *changes, target], check=True)
    subprocess.run(["codesign", "--force", "-s", "-", target], check=True)

for tool in ("ffmpeg", "ffprobe"):
    bundle(Path(shutil.which(tool)))
    subprocess.run([dest / tool, "-version"], check=True, stdout=subprocess.DEVNULL)
print(f"Bundled {len(seen)} media binaries")
