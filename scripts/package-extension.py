#!/usr/bin/env python3
# @created 2026-12-09
# @description 将已构建的 Chrome 扩展打包为商店可接受的 ZIP
# @author yunhungo
"""Package the current Chrome build with the project's MIT license."""
from argparse import ArgumentParser
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile
import json

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / 'extension' / 'dist'


def main() -> None:
    parser = ArgumentParser(description=__doc__)
    parser.add_argument('output_dir', type=Path)
    args = parser.parse_args()
    if args.output_dir.resolve().is_relative_to(DIST.resolve()):
        parser.error('Choose an output directory outside extension/dist')

    source = json.loads((DIST.parent / 'manifest.json').read_text())
    manifest = json.loads((DIST / 'manifest.json').read_text())
    if manifest != source:
        parser.error('Run npm run build:extension before packaging')

    args.output_dir.mkdir(parents=True, exist_ok=True)
    output = args.output_dir / f'DSQuick-Chrome-{manifest["version"]}.zip'
    with TemporaryDirectory(dir=args.output_dir) as temporary:
        archive_path = Path(temporary) / output.name
        with ZipFile(archive_path, 'w', compression=ZIP_DEFLATED) as archive:
            for file in sorted(DIST.rglob('*')):
                relative = file.relative_to(DIST)
                if file.is_file() and not any(part.startswith('.') for part in relative.parts):
                    archive.write(file, relative.as_posix())
            archive.write(ROOT / 'LICENSE', 'LICENSE')
        archive_path.replace(output)
    print(output)


if __name__ == '__main__':
    main()
