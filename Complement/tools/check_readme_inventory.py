#!/usr/bin/env python3
"""Keep the root README repository inventory in sync with Git.

The generated block is deterministic across local Windows checkouts and CI:

* Git-tracked directories/files come from ``HEAD``.
* Known local-only directories are listed explicitly and never enter the ZIP.
* ``--check`` fails when README.md has drifted from that inventory.

Usage:
  python Complement/tools/check_readme_inventory.py --check
  python Complement/tools/check_readme_inventory.py --write
"""
from __future__ import annotations

import argparse
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
README = ROOT / 'README.md'
START = '<!-- README-INVENTORY:START -->'
END = '<!-- README-INVENTORY:END -->'
TRACE = 'Complement/TRACE Engine(EDM-Takens CCM)'
GRAPH = 'Complement/GraphRAG-神纪图谱'

DESCRIPTIONS = {
    '.github': 'GitHub Actions 配置',
    '.github/workflows': 'CI 工作流：仓库清单与 Complement 校验',
    'Base': 'SayHelp 静态前端与交互页面',
    'Base/CSS': '公共样式',
    'Base/IMAGE': '前端图片资源',
    'Base/JS': '前端交互脚本',
    'Base/Miscellanies': '前端杂项资源',
    'Base/Research': '前端研究与展示资源',
    'Complement': '因果分析工具链、知识图谱与发布工具',
    'Complement/Docs': '系统级文档中心',
    'Complement/GraphRAG-神纪图谱': '《神纪》GraphRAG 与 MCP 成品',
    f'{GRAPH}/docs': 'GraphRAG 架构、配置、数据与维护文档',
    f'{GRAPH}/graphrag_compat': 'GraphRAG 兼容层与测试',
    f'{GRAPH}/mcp': 'MCP 服务入口',
    f'{GRAPH}/project': 'GraphRAG 项目数据与索引',
    f'{GRAPH}/scripts': '启动、自检、重建与停止脚本',
    f'{GRAPH}/visualization': '图谱可视化资源',
    'Complement/shared': '跨 Web 服务共享的隧道与运行辅助',
    'Complement/tools': '环境、文档、发布、语料与模型工具',
    TRACE: '五大因果分析项目、模型与研究报告',
    f'{TRACE}/Models': '模型配置与本地权重（权重不入 Git）',
    f'{TRACE}/edm-takens': 'EDM、HAVOK 与 CCM 核心库',
    f'{TRACE}/edm-takens-web': 'EDM Web 后端与前端',
    f'{TRACE}/shared': 'TRACE 服务共享主题与鉴权模块',
    f'{TRACE}/trace-engine': 'TRACE 因果发现与模型推理引擎',
    f'{TRACE}/trace-engine-web': 'TRACE Web 服务',
    f'{TRACE}/trace-to-edm': 'TRACE 输出到 EDM 输入的桥接层',
    f'{TRACE}/研究汇报': '系统论文与历史研究归档',
    f'{TRACE}/研究汇报/archive': '历史版本论文',
    f'{TRACE}/研究汇报/news_corpus_2024_auto': '本地新闻语料（不入 Git 与发布包）',
    'Core-Magician': '核心文献、经卷与研报',
    'Core-Magician/研报': '专题研究报告',
    'Miscellanies': '杂集、经卷附录与效能论证交付包',
    'Miscellanies/存在显影': '本地教学与对照材料（不入 Git）',
    'Obsolete': '旧档与保留参考',
    'Obsolete/Behind-The-Scenes': '旧版幕后材料',
    'Remarks': '札记与比修斯书相关文献',
    'Complement/神纪-注释工程': '本地神纪注释工作区（不入 Git）',
    '.claude': '本地 Codex/Claude 工作配置（不入 Git）',
    'release': '本地发布包、manifest 与题词记录（不入 Git）',
    '.gitattributes': '跨平台行尾与二进制规则',
    '.gitignore': 'Git 忽略边界',
    'LICENSE': 'MIT 许可证',
    'README.md': '仓库总入口与同步总览',
    'generate-pdf-data.js': 'PDF 索引数据生成脚本',
    'netlify.toml': 'SayHelp 门户部署配置',
    'package.json': '仓库级 Node 脚本与元数据',
    '即在之書 - [心之唱诵].rar': '《即在之书》归档包（心之唱诵）',
    '太易序列 - [名为天国的钥匙].rar': '《太易序列》归档包（名为天国的钥匙）',
    '神纪 - [一前传 + 二部曲 + 三公式 + 二外传 + 二番外].rar': '《神纪》合集归档包',
}

LOCAL_ONLY = {
    '.claude',
    'release',
    'Complement/神纪-注释工程',
    'Miscellanies/存在显影',
    f'{TRACE}/Models',
    f'{TRACE}/研究汇报/news_corpus_2024_auto',
}


def git_paths() -> list[str]:
    proc = subprocess.run(
        ['git', 'ls-tree', '-r', '--name-only', '-z', 'HEAD'],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode:
        detail = proc.stderr.decode('utf-8', errors='replace').strip()
        raise RuntimeError(f'git ls-tree failed: {detail}')
    return [item.decode('utf-8') for item in proc.stdout.split(b'\0') if item]


def child_dirs(paths: list[str], prefix: str) -> set[str]:
    needle = prefix.rstrip('/') + '/'
    found: set[str] = set()
    for path in paths:
        if not path.startswith(needle):
            continue
        remainder = path[len(needle):]
        parts = remainder.split('/')
        if len(parts) > 1:
            found.add(needle + parts[0])
    return found


def tracked_entries(paths: list[str]) -> tuple[set[str], set[str]]:
    dirs: set[str] = set()
    files = {path for path in paths if '/' not in path}
    top_dirs = {path.split('/', 1)[0] for path in paths if '/' in path}
    dirs.update(top_dirs)
    for prefix in ('Base', 'Complement', 'Core-Magician', 'Obsolete', '.github', GRAPH, TRACE):
        dirs.update(child_dirs(paths, prefix))
    dirs.update(child_dirs(paths, f'{TRACE}/研究汇报'))
    return dirs, files


def sort_key(path: str) -> tuple[str, ...]:
    return tuple(part.casefold() for part in path.split('/'))


def render() -> str:
    tracked_dirs, tracked_files = tracked_entries(git_paths())
    entries: list[tuple[str, str]] = []
    entries.extend((path, 'Git 目录') for path in tracked_dirs)
    entries.extend((path, 'Git 资源') for path in tracked_files)
    entries.extend((path, '本地目录') for path in LOCAL_ONLY)

    missing = sorted({path for path, _ in entries if path not in DESCRIPTIONS}, key=sort_key)
    if missing:
        raise RuntimeError(
            'Missing README inventory descriptions for:\n  ' + '\n  '.join(missing)
        )

    lines = [
        START,
        '> 同步边界：Git 条目取自当前 `HEAD`；本地目录只作说明，不进入源码包。'
        ' CI 与发布前运行 `python Complement/tools/check_readme_inventory.py --check`，'
        '结构或说明漂移时直接失败。',
        '',
        '| 路径 | 类型 | 职责 |',
        '| :--- | :--- | :--- |',
    ]
    for path, kind in sorted(entries, key=lambda item: sort_key(item[0])):
        display = f'`{path}/`' if path in tracked_dirs or path in LOCAL_ONLY else f'`{path}`'
        lines.append(f'| {display} | {kind} | {DESCRIPTIONS[path]} |')
    lines.append(END)
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--check', action='store_true', help='fail if README is out of sync')
    group.add_argument('--write', action='store_true', help='replace the managed README block')
    args = parser.parse_args()

    try:
        generated = render()
        raw = README.read_bytes()
        text = raw.decode('utf-8')
        newline = '\r\n' if '\r\n' in text else '\n'
        generated = generated.replace('\n', newline)

        start = text.find(START)
        end = text.find(END)
        if start < 0 or end < 0 or end < start:
            raise RuntimeError(f'README inventory markers missing or malformed: {README}')
        end += len(END)
        updated = text[:start] + generated + text[end:]

        if args.write:
            README.write_bytes(updated.encode('utf-8'))
            print(f'[inventory] updated {README}')
            return 0
        if updated != text:
            print('[inventory] README inventory is out of sync; run with --write', file=sys.stderr)
            return 1
        count = generated.count(newline + '| `')
        print(f'[inventory] README inventory matches HEAD ({count} entries)')
        return 0
    except Exception as exc:
        print(f'[inventory] ERROR: {exc}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())