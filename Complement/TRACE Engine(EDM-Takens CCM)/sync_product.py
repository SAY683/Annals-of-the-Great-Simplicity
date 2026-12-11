"""
将 trace-engine 与 trace-engine-web 同步到成品目录，并重新整理为子目录结构。
排除运行时产物（outputs, __pycache__, .git, node_modules, work 等）。

路径可通过环境变量覆盖，默认基于脚本自身位置自动推断（无硬编码绝对路径）：
  TRACE_PRODUCT_DIR  -> 外置成品目录（可选；自包含布局下默认只做有界清理与检查）
  TRACE_SRC_ENGINE   -> trace-engine 源码目录（默认从脚本位置推断）
  TRACE_SRC_WEB      -> trace-engine-web 源码目录（默认从脚本位置推断）
  TRACE_SRC_DATA     -> 测试数据目录（默认从脚本位置推断）
"""
import fnmatch
import os
import shutil
import sys
import tempfile
import warnings
from pathlib import Path


def _existing_child_dir(parent: Path, preferred_name: str) -> Path:
    """Prefer ``Models/`` but reuse an existing case-variant directory."""
    exact = parent / preferred_name
    if exact.is_dir():
        return exact
    wanted = preferred_name.casefold()
    try:
        for child in parent.iterdir():
            if child.is_dir() and child.name.casefold() == wanted:
                return child
    except OSError:
        pass
    return exact

# P0-03 修复：移除所有硬编码绝对路径，改为基于脚本自身位置推断。
# 支持两种源码布局：
#   1. 开发布局：脚本在 trace-engine-web/work/sync_product.py
#      → 从开发源码树向显式目标目录同步
#   2. 自包含布局：脚本在便携成品根 sync_product.py
#      → 默认对当前源码树执行有界清理与完整性检查；显式外置目标时构建镜像
_SCRIPT_PATH = Path(__file__).resolve()
_SCRIPT_DIR = _SCRIPT_PATH.parent

# 源码树是否已是便携布局；这与本次目标是否就是源码树是两个概念。
_SELF_CONTAINED = (_SCRIPT_DIR / 'trace-engine').is_dir() and (_SCRIPT_DIR / 'trace-engine-web').is_dir()

if _SELF_CONTAINED:
    _WEB_ROOT = _SCRIPT_DIR / 'trace-engine-web'
    _SKILLS_ROOT = _SCRIPT_DIR
else:
    _WEB_ROOT = _SCRIPT_PATH.parent.parent
    _SKILLS_ROOT = _WEB_ROOT.parent


def configure_product(target: str | Path):
    global product, dst_engine, dst_web, dst_edm_takens, dst_edm_takens_web
    product = Path(target).expanduser().resolve()
    dst_engine = product / 'trace-engine'
    dst_web = product / 'trace-engine-web'
    dst_edm_takens = product / 'edm-takens'
    dst_edm_takens_web = product / 'edm-takens-web'


def _is_self_contained_target() -> bool:
    return product.resolve() == _SCRIPT_DIR.resolve()


_env_product = os.environ.get('TRACE_PRODUCT_DIR')
if _env_product:
    configure_product(_env_product)
else:
    _candidate_portable = _SKILLS_ROOT / 'TRACE Engine(EDM-Takens CCM)'
    if _candidate_portable.exists():
        configure_product(_candidate_portable)
    elif _SELF_CONTAINED:
        configure_product(_SCRIPT_DIR)
        print(f'[sync_product] 检测到自包含源码树: {product}')
        print('[sync_product] 仅执行有界临时清理与完整性检查；独立镜像请设置 TRACE_PRODUCT_DIR。')
    else:
        print('[sync_product] 错误：TRACE_PRODUCT_DIR 环境变量未设置，且未探测到便携布局。')
        print('[sync_product] 请通过环境变量 TRACE_PRODUCT_DIR 或命令行参数 --product 指定成品目录。')
        sys.exit(2)

_SOURCE_ROOT = _SCRIPT_DIR

# 源码目录：基于脚本位置推断，可被环境变量覆盖
src_engine = Path(os.environ.get('TRACE_SRC_ENGINE') or (_SKILLS_ROOT / 'trace-engine'))
src_web = Path(os.environ.get('TRACE_SRC_WEB') or _WEB_ROOT)
src_data = Path(os.environ.get('TRACE_SRC_DATA') or (_SKILLS_ROOT / 'trace-engine' / 'date'))

# ROUND28 新增: EDM-TAKENS 核心库与 Web 项目源码路径
# 在自包含便携布局下, _SKILLS_ROOT 指向便携目录本身,
# 但 EDM-TAKENS 开发源码位于便携目录的父级 Skill/ 目录.
# 因此需要探测多个候选路径, 找到真正的开发源码.
_dev_skill_root = _SKILLS_ROOT  # 开发布局: .skills/ 或 Skill/
if _SELF_CONTAINED:
    # 自包含布局: 便携目录的父级可能有 Skill/ 目录
    _candidate_skill = _SCRIPT_DIR.parent / 'Skill'
    if _candidate_skill.is_dir():
        _dev_skill_root = _candidate_skill
    else:
        # 也可能在 .skills/ 目录下
        _candidate_dot_skills = _SCRIPT_DIR.parent / '.skills'
        if _candidate_dot_skills.is_dir():
            _dev_skill_root = _candidate_dot_skills

src_edm_takens = Path(os.environ.get('TRACE_SRC_EDM_TAKENS') or (_dev_skill_root / 'edm-takens'))
src_edm_takens_web = Path(os.environ.get('TRACE_SRC_EDM_TAKENS_WEB') or (_dev_skill_root / 'edm-takens-web'))

# 运行时产物排除模式
# R45-D 修复 (ROUND45 P0): 新增废话文档排除, 防止"修改记录/变更日志"类文档
# 污染成品目录. 成品目录只呈现最好的状态和可解释性, 不记录"我们改了什么".
engine_ignore = shutil.ignore_patterns(
    '__pycache__', '*.pyc', '*.pyo', '.git', '.gitignore',
    'outputs', 'work', 'node_modules', 'package-lock.json',
    # R45-D: 内部审计报告 (废话文档, 非可解释性)
    'secret_adoption_audit.md',
)
web_ignore = shutil.ignore_patterns(
    '__pycache__', '*.pyc', '*.pyo', '.git', '.gitignore',
    'node_modules', 'package-lock.json', 'work', 'outputs',
    'uploads', 'web_*_result*.json', 'test_min*.bat', '18)',
    # R37-B 修复 (ROUND37 P0): round33_* 运行时测试产物排除.
    # 病灶: Skill/trace-engine-web 中残留 round33_*_results.json, round33_e2e_test.*,
    # sample_input.txt 等测试产物, 未在 ignore 列表中, 同步会反向污染便携目录.
    'round33_*', 'sample_input.txt',
    # R37-B 修复: tunnel_logs/ 运行时日志目录排除
    'tunnel_logs',
)
# ROUND28 新增: EDM-TAKENS 核心库排除模式
# 排除 __pycache__、.git、生成的图片、运行时输出
# R45-D 修复 (ROUND45 P0): 新增废话文档排除 (CHANGELOG/VERSIONS/diff_report/
# optimization_potentials/secret_adoption_audit), 防止"修改记录/变更日志"类
# 文档污染成品目录. 成品目录只呈现最好的状态和可解释性, 不记录"我们改了什么".
edm_takens_ignore = shutil.ignore_patterns(
    '__pycache__', '*.pyc', '*.pyo', '.git', '.gitignore',
    '*.png', 'outputs', 'work', '.pytest_cache',
    # R45-D: 废话文档排除 (修改记录/变更日志/版本记录/内部审计)
    'CHANGELOG.md', 'VERSIONS.md',
    '*_diff_report.md', '*_optimization_potentials.md',
    'secret_adoption_audit.md',
)
# ROUND28 新增: EDM-TAKENS Web 排除模式
# 排除 node_modules、__pycache__、运行时输出
# P1 修缮（2026-08-03）: 新增 jobs.sqlite / *.sqlite / *.db 排除,
# 防止 edm-takens-web 运行时生成的任务数据库被反向同步污染源码目录与便携目录。
# 病灶: backend/job_store.py:206 默认将 jobs.sqlite 写入项目根 (edm-takens-web/),
# 原版 ignore 未排除 → 同步时该文件会被复制到便携目录, 携带旧任务历史与可能的敏感数据。
# P0 修缮（ROUND32 三视角评审-架构师）: 新增 results 排除,
# 病灶: results/<job_id>/config_*.json 含开发者用户名绝对路径
# (C:\Users\SAY\AppData\Local\Temp\edmtakens_*.csv), 同步会泄露开发者环境
# 且携带旧任务历史时间戳, 违反 "Runtime artifacts must be excluded from packaging".
edm_takens_web_ignore = shutil.ignore_patterns(
    '__pycache__', '*.pyc', '*.pyo', '.git', '.gitignore',
    'node_modules', 'package-lock.json', 'work', 'outputs',
    'uploads', '*.log', 'data/uploads', '.pytest_cache',
    # P1 修缮: 运行时 SQLite 数据库防护
    'jobs.sqlite', '*.sqlite', '*.sqlite-journal', '*.sqlite-wal', '*.sqlite-shm', '*.db',
    # P0 修缮: 运行时分析结果目录 (含绝对路径泄露)
    'results',
    # R36-A 修复 (ROUND36 P1 安全): .env 文件排除, 防止 API 密钥等敏感信息泄露
    '.env', '.env.local', '.env.*',
    # R37-B 修复 (ROUND37 P0): round33_* 运行时测试产物排除.
    # 病灶: Skill/edm-takens-web 中残留 round33_e_direct_*.json, round33_e_direct_analysis.py,
    # round33_e_three_perspectives.json 等测试产物, 未在 ignore 列表中,
    # sync_edm_takens_projects() 会将其复制到便携目录, 反向污染.
    'round33_e_*', 'round33_*_results.json', 'round33_*_result.json',
    'round33_e2e_test.*', 'sample_input.txt',
    # R45-D 修复 (ROUND45 P0): 废话文档排除 (变更日志/版本记录)
    'CHANGELOG.md', 'VERSIONS.md',
)


def safe_rmtree(path: Path):
    if path.exists():
        shutil.rmtree(path)


def _clean_directory_contents(dst: Path, keep: set):
    """清空 dst 下除 keep 外的所有内容，用于目录被锁定时避免 rmtree(dst)。"""
    removed = 0
    for item in dst.iterdir():
        if item.name in keep:
            continue
        try:
            if item.is_dir():
                shutil.rmtree(item)
            else:
                item.unlink()
            removed += 1
        except Exception as e:
            print(f'  无法清理 {item.name}: {e}')
    return removed


def safe_copytree(src: Path, dst: Path, ignore, preserve=None):
    """复制目录，删除 dst 前先保留指定子目录（如 node_modules）。

    若 dst 被其它进程占用导致无法删除，则改为清空 dst 内部内容（保留 preserve 项），
    再 dirs_exist_ok=True 覆盖，避免旧文件残留。
    """
    preserve = preserve or []
    preserved = []
    dst_existed = dst.exists()
    if preserve and dst_existed:
        for name in preserve:
            src_item = dst / name
            if src_item.exists():
                tmp = Path(tempfile.gettempdir()) / f'trace_sync_preserve_{name}_{os.getpid()}'
                if tmp.exists():
                    safe_rmtree(tmp)
                try:
                    shutil.move(str(src_item), str(tmp))
                    preserved.append((name, tmp))
                except Exception as e:
                    print(f'  无法保留 {name}: {e}')
    if dst_existed:
        try:
            safe_rmtree(dst)
            shutil.copytree(src, dst, ignore=ignore)
        except PermissionError as e:
            print(f'  警告: 无法删除旧目录 {dst}（可能被占用: {e}），改为清空内部内容后覆盖...')
            keep = set(preserve) | {name for name, _ in preserved}
            cleaned = _clean_directory_contents(dst, keep)
            shutil.copytree(src, dst, ignore=ignore, dirs_exist_ok=True)
            print(f'  覆盖完成（清理 {cleaned} 项旧内容）')
    else:
        shutil.copytree(src, dst, ignore=ignore)
    for name, tmp in preserved:
        target = dst / name
        if tmp.exists():
            try:
                if target.exists():
                    safe_rmtree(target)
                shutil.move(str(tmp), str(target))
                print(f'  保留: {name}')
            except Exception as e:
                print(f'  无法恢复保留项 {name}: {e}')


def copy_existing_root_to_engine():
    """将成品目录根下现有内容迁移到 trace-engine/ 子目录。

    保留 verify_portable.py、sync_product.py 与 README.md 在成品根，便于用户直接运行审计、重新同步和查阅说明。
    """
    dst_engine.mkdir(parents=True, exist_ok=True)
    keep_root = {'verify_portable.py', 'sync_product.py', 'README.md'}
    # trace-to-edm 与 Models 应保留在成品根目录，与 trace-engine、trace-engine-web 同级
    # ROUND28: 新增 edm-takens 和 edm-takens-web 作为同级保留项
    keep_siblings = {'trace-engine', 'trace-engine-web', 'trace-to-edm', 'edm-takens', 'edm-takens-web', 'shared', 'Models', '研究汇报'}
    for item in product.iterdir():
        if item.name in keep_siblings or item.name in keep_root:
            continue
        target = dst_engine / item.name
        if target.exists():
            if item.is_dir():
                safe_rmtree(target)
            else:
                target.unlink()
        if item.is_dir():
            shutil.copytree(item, target, ignore=engine_ignore, dirs_exist_ok=True)
        else:
            shutil.copy2(item, target)
        print(f'  迁移: {item.name} -> trace-engine/{item.name}')


def remove_old_root_after_migration():
    """迁移完成后删除成品目录根下的旧内容。

    保留 trace-engine、trace-engine-web、trace-to-edm、Models、verify_portable.py、sync_product.py 与 README.md，避免先删后写。

    P1 修缮（2026-08-03）: 新增白名单保护 PORTABLE_TECHNICAL_GUIDE.md、
    test_mcp_protocol.py、test_cross_project_http.py 等必需文件，
    原版误删这些文件导致便携目录验证脚手架缺失。
    """
    keep_root = {
        'verify_portable.py', 'sync_product.py', 'README.md',
        # P1 修缮：保护测试脚手架与技术文档
        'PORTABLE_TECHNICAL_GUIDE.md',
        'MODEL_LICENSE.md',
        'test_mcp_protocol.py',
        'test_cross_project_http.py',
    }
    keep_siblings = {'trace-engine', 'trace-engine-web', 'trace-to-edm', 'edm-takens', 'edm-takens-web', 'shared', 'Models', '研究汇报'}
    for item in product.iterdir():
        if item.name in keep_siblings or item.name in keep_root:
            continue
        if item.is_dir():
            safe_rmtree(item)
        else:
            item.unlink()
        print(f'  清理旧项: {item.name}')


def remove_misplaced_verify_script():
    """删除误同步到 trace-engine/ 下的 verify_portable.py（审计脚本应只在成品根）。"""
    misplaced = dst_engine / 'verify_portable.py'
    if misplaced.exists():
        try:
            misplaced.unlink()
            print(f'  删除误放置项: trace-engine/verify_portable.py')
        except Exception as e:
            print(f'  无法删除 trace-engine/verify_portable.py: {e}')


def remove_legacy_engine_files():
    """删除 trace-engine 子目录下的历史遗留文件（如旧命名 trrace_*.py、误放置的根级 presets.py 等）。"""
    legacy = [
        dst_engine / 'trrace_cli.py',
        dst_engine / 'trrace_loader.py',
        # trace-engine/ 根目录的 presets.py 是旧版 v3 预设文件，
        # 会遮蔽 examples/counterfactual_hybrid/presets.py（含 load_presets），
        # 导致 llama_worker.py ImportError → SUPER 模式启动超时
        dst_engine / 'presets.py',
        # 临时检查脚本，不属于 skill 产物
        dst_engine / '_check_config.py',
    ]
    for f in legacy:
        if f.exists():
            f.unlink()
            print(f'  删除遗留文件: {f.name}')


def cleanup_web_runtime_artifacts(dst: Path):
    """清理成品 trace-engine-web 中的运行时产物，避免增量覆盖遗留旧文件。"""
    patterns = ['web_*_result*.json', 'test_min*.bat', '18)']
    removed = 0
    for pat in patterns:
        for f in dst.glob(pat):
            try:
                if f.is_file():
                    f.unlink()
                    removed += 1
            except Exception as e:
                print(f'  无法删除 {f.name}: {e}')
    for name in ['outputs', 'uploads']:
        d = dst / name
        if d.exists():
            try:
                safe_rmtree(d)
                removed += 1
            except Exception as e:
                print(f'  无法删除 {name}: {e}')
    if removed:
        print(f'  清理运行时产物: {removed} 项')


def copy_data_to_engine():
    """将 TRACE/date 测试数据复制到成品 trace-engine/date，保证独立可运行。"""
    if not src_data.exists():
        print(f'  跳过: 未找到源数据目录 {src_data}')
        return
    dst_data = dst_engine / 'date'
    dst_data.mkdir(parents=True, exist_ok=True)
    for item in src_data.iterdir():
        target = dst_data / item.name
        if target.exists():
            if item.is_dir():
                safe_rmtree(target)
            else:
                target.unlink()
        if item.is_dir():
            shutil.copytree(item, target, ignore=engine_ignore, dirs_exist_ok=True)
        else:
            shutil.copy2(item, target)
    print(f'  已同步数据: {dst_data}')


def copy_models_to_engine():
    """将源模型复制到成品 trace-engine/Models 与成品根 Models/，
    使 SUPER 模式无需额外下载即可使用，同时满足 trace-to-edm config.py 的便携式布局探测。
    大文件默认跳过 .gitignore 排除项。"""
    # P0 修复 (2026-07-30): 移除硬编码绝对路径，改为基于脚本位置推断 + 环境变量覆盖。
    # 候选顺序: TRACE_SRC_MODELS 环境变量 > _SKILLS_ROOT/Models > _SKILLS_ROOT/trace-engine/Models
    _candidate_models = [
        _SKILLS_ROOT / 'Models',
        _SKILLS_ROOT / 'trace-engine' / 'Models',
        _SKILLS_ROOT / 'trace-engine' / 'models',
    ]
    configured_models = os.environ.get('TRACE_SRC_MODELS')
    src_models = Path(configured_models).expanduser() if configured_models else None
    if src_models is None or not src_models.is_dir() or not any(src_models.iterdir()):
        src_models = None
        for candidate in _candidate_models:
            if candidate.is_dir() and any(candidate.iterdir()):
                src_models = candidate
                break
    if src_models is None:
        print(f'  跳过: 未找到源模型目录 (候选: {[str(c) for c in _candidate_models]})')
        return

    # 目标 1: trace-engine/Models（引擎内部使用；复用已有大小写变体）
    dst_models = _existing_child_dir(dst_engine, 'Models')
    dst_models.mkdir(parents=True, exist_ok=True)

    # 目标 2: 成品根 Models/（供 trace-to-edm / config.py 便携式布局探测）
    root_models = product / 'Models'
    root_models.mkdir(parents=True, exist_ok=True)

    for item in src_models.iterdir():
        if not item.is_dir():
            continue
        for dst in [dst_models, root_models]:
            target = dst / item.name
            if target.exists():
                # Skip identical-size models; preserve mismatched targets for manual review.
                src_size = sum(f.stat().st_size for f in item.rglob('*') if f.is_file())
                dst_size = sum(f.stat().st_size for f in target.rglob('*') if f.is_file())
                if src_size == dst_size:
                    if dst == dst_models:
                        print(f'  模型已存在且大小一致: {item.name}')
                    continue
                print(f'  警告: 模型目录大小不一致，保留现有文件以避免覆盖: {target}')
                continue
            shutil.copytree(item, target, ignore=engine_ignore)
            if dst == dst_models:
                size_mb = sum(f.stat().st_size for f in target.rglob('*') if f.is_file()) / 1e6
                print(f'  已同步模型: {item.name} ({size_mb:.1f} MB)')
    print(f'  已同步模型目录: {dst_models}')
    print(f'  已同步模型目录: {root_models}')


def copy_audit_scripts_to_root():
    """将审计与同步脚本复制到成品根，便于用户直接运行。

    P0 修复 (2026-07-30): 在自包含布局下，sync_product.py 和 verify_portable.py
    可能已在成品根（即脚本所在目录），此时无需复制；在开发布局下从 src_web/work/ 复制。
    """
    # 候选源路径：开发布局 src_web/work/ 或自包含布局 _SCRIPT_DIR
    candidates = {
        'verify_portable.py': [
            src_web / 'work' / 'verify_portable.py',
            _SCRIPT_DIR / 'verify_portable.py',
            _SCRIPT_DIR / 'trace-engine-web' / 'work' / 'verify_portable.py',
        ],
        'sync_product.py': [
            src_web / 'work' / 'sync_product.py',
            _SCRIPT_PATH,  # 脚本自身
            _SCRIPT_DIR / 'sync_product.py',
        ],
    }
    for name, src_candidates in candidates.items():
        target = product / name
        # 如果目标已存在且源就是自身，跳过
        if target.resolve() == _SCRIPT_PATH.resolve():
            print(f'  跳过自复制: {name}')
            continue
        src_path = None
        for cand in src_candidates:
            if cand.exists() and cand.resolve() != target.resolve():
                src_path = cand
                break
        if not src_path:
            print(f'  跳过: 未找到 {name} 的源文件')
            continue
        try:
            shutil.copy2(src_path, target)
            print(f'  已复制审计脚本到成品根: {name}')
        except Exception as e:
            print(f'  无法复制 {name}: {e}')


def _iter_product_tree():
    for current, dirs, files in os.walk(product):
        dirs[:] = [name for name in dirs if name not in {'.git', '.venv', 'node_modules'}]
        yield Path(current), dirs, files


def cleanup_self_contained_runtime():
    patterns = ('.tmp_*.py', '.tmp_*.js', 'web_*_result*.json', 'test_min*.bat')
    removed = 0
    for pattern in patterns:
        for path in dst_web.glob(pattern):
            if path.is_file():
                path.unlink()
                removed += 1
    print(f'[sync_product] 自包含临时文件清理: {removed} 项')


def cleanup_product_pollution():
    """清理独立镜像中已知运行残留与不应随产品分发的开发记录。

    只操作 product 内部；遍历跳过 .git、虚拟环境和 node_modules。
    自包含源码树不会调用此函数。
    """
    print('\n[R45] 主动清理成品目录污染文件 (开箱即用语义保障)')
    removed_count = 0

    docs_meta = product / 'Docs' / 'META_THINKING'
    if docs_meta.is_dir():
        try:
            file_count = sum(1 for path in docs_meta.rglob('*') if path.is_file())
            safe_rmtree(docs_meta)
            print(f'  [OK] 删除目标内进度归档: {docs_meta} ({file_count} 个文件)')
            removed_count += file_count
        except Exception as e:
            print(f'  [FAIL] 无法清理 {docs_meta}: {e}')

    pollution_doc_patterns = (
        'ROUND*_META_THINKING.md',
        'ROUND*_AUDIT.md',
        '*.pyc',
        'CHANGELOG.md',
        'VERSIONS.md',
        'META_AUDIT_CHANGELOG.md',
        'DOC_SYNC_REPORT.md',
        '*_diff_report.md',
        '*_optimization_potentials.md',
        'secret_adoption_audit.md',
    )
    for current, dirs, files in _iter_product_tree():
        if '__pycache__' in dirs:
            target = current / '__pycache__'
            try:
                file_count = sum(1 for path in target.iterdir() if path.is_file())
                safe_rmtree(target)
                dirs.remove('__pycache__')
                print(f'  [OK] 删除运行时缓存: {target} ({file_count} 个文件)')
                removed_count += file_count
            except Exception as e:
                print(f'  [FAIL] 无法清理 {target}: {e}')
        for name in files:
            if not any(fnmatch.fnmatchcase(name, pattern) for pattern in pollution_doc_patterns):
                continue
            path = current / name
            try:
                path.unlink()
                print(f'  [OK] 清理匹配文件: {path}')
                removed_count += 1
            except Exception as e:
                print(f'  [FAIL] 无法清理 {path}: {e}')

    if removed_count == 0:
        print('  无污染文件需清理')
    else:
        print(f'  清理完成: 共删除 {removed_count} 项污染文件')


def sync_research_reports():
    """将仓库内最终论文同步到独立便携镜像。"""
    paper_src = _SCRIPT_DIR / '研究汇报' / '五大项目算法模型论文.md'
    if not paper_src.is_file():
        print(f'  跳过: 未找到研究论文 {paper_src}')
        return

    dst_reports = product / '研究汇报'
    paper_dst = dst_reports / paper_src.name
    if paper_src.resolve() == paper_dst.resolve():
        print(f'  跳过同路径论文: {paper_src}')
        return

    dst_reports.mkdir(parents=True, exist_ok=True)
    shutil.copy2(paper_src, paper_dst)
    print(f'  已同步研究论文: {paper_dst}')


def sync_edm_takens_projects():
    """ROUND28 新增: 同步 EDM-TAKENS 核心库和 Web 项目到便携目录.

    将 Skill/edm-takens (CLI 核心库) 和 Skill/edm-takens-web (Web 服务)
    同步到便携目录下的 edm-takens/ 和 edm-takens-web/ 子目录.

    这是便携目录"开箱即用"要求的关键补充: 科研用户无需访问开发源码树,
    即可在便携目录中直接运行 EDM-TAKENS 的 CLI 和 Web 两种接口.

    同步策略:
      - edm-takens: 全量复制 src/、tests/、docs/、examples/ 及根级配置文件
      - edm-takens-web: 全量复制 backend/、frontend/、docs/、data/ 及根级配置文件
      - 排除 __pycache__、.git、node_modules、运行时输出等产物
    """
    print('\n[ROUND28] 同步 EDM-TAKENS 核心库和 Web 项目')

    # R48-A 修复 (ROUND48 P0): 自包含布局下 src==dst 时跳过, 防止自我删除.
    # 病灶: 自包含布局下若 Complement/Skill/ 不存在, _dev_skill_root 回退到
    # _SCRIPT_DIR, 导致 src_edm_takens == dst_edm_takens. 原 safe_rmtree 删除后
    # copytree 找不到源路径, 抛 FileNotFoundError, sync_research_reports() 因
    # 异常未执行 — 这就是 ROUND37 声称"研究汇报文件夹创建"但实际不存在的根因.
    _edm_takens_self_overlap = src_edm_takens.resolve() == dst_edm_takens.resolve()
    _edm_takens_web_self_overlap = src_edm_takens_web.resolve() == dst_edm_takens_web.resolve()

    # 1. 同步 edm-takens 核心库 (CLI)
    if _edm_takens_self_overlap:
        print('  跳过: 自包含布局下 edm-takens 源==目标, 无需同步')
    elif src_edm_takens.exists():
        print(f'  源: {src_edm_takens}')
        # 删除旧目标后复制 (不保留 node_modules, 因为 edm-takens 是纯 Python)
        if dst_edm_takens.exists():
            try:
                safe_rmtree(dst_edm_takens)
            except PermissionError:
                print(f'  警告: 无法删除旧 {dst_edm_takens.name}, 改为覆盖')
        shutil.copytree(src_edm_takens, dst_edm_takens, ignore=edm_takens_ignore)
        print(f'  已同步 edm-takens 核心库 -> {dst_edm_takens}')

        # 验证关键文件存在性
        edmtakens_critical = [
            dst_edm_takens / 'src' / 'pipeline.py',
            dst_edm_takens / 'src' / 'ccm_causality.py',
            dst_edm_takens / 'src' / 'sovereign_havok.py',
            dst_edm_takens / 'src' / '_numpy_edm.py',
            dst_edm_takens / 'src' / '_numeric_constants.py',
            dst_edm_takens / 'src' / 'surrogate_test.py',
            dst_edm_takens / 'run_pipeline.py',
            dst_edm_takens / 'run_tests.py',
            dst_edm_takens / 'docs' / 'ALGORITHM_AUDIT.md',
        ]
        missing = [str(f.relative_to(product)) for f in edmtakens_critical if not f.exists()]
        if missing:
            print(f'  ⚠ edm-takens 缺失关键文件 ({len(missing)}): {missing}')
        else:
            print(f'  ✓ edm-takens 关键文件齐全 ({len(edmtakens_critical)} 项)')
    else:
        print(f'  跳过: 未找到 edm-takens 源码目录 {src_edm_takens}')

    # 2. 同步 edm-takens-web (Web 服务)
    if _edm_takens_web_self_overlap:
        print('  跳过: 自包含布局下 edm-takens-web 源==目标, 无需同步')
    elif src_edm_takens_web.exists():
        print(f'  源: {src_edm_takens_web}')
        # 保留 node_modules (如果已存在), 避免每次重新 npm install
        safe_copytree(src_edm_takens_web, dst_edm_takens_web,
                      edm_takens_web_ignore, preserve=['node_modules'])
        print(f'  已同步 edm-takens-web -> {dst_edm_takens_web}')

        # 验证关键文件存在性
        edmtakens_web_critical = [
            dst_edm_takens_web / 'backend' / 'api.py',
            dst_edm_takens_web / 'backend' / 'sync_check.py',
            dst_edm_takens_web / 'backend' / 'services' / 'summary_builder.py',
            dst_edm_takens_web / 'backend' / 'edmtakens' / 'pipeline.py',
            dst_edm_takens_web / 'backend' / 'edmtakens' / 'ccm_causality.py',
            dst_edm_takens_web / 'frontend' / 'src' / 'main.js',
            dst_edm_takens_web / 'frontend' / 'src' / 'style.css',
            dst_edm_takens_web / 'frontend' / 'index.html',
            dst_edm_takens_web / 'docs' / 'ALGORITHM_AUDIT.md',
            dst_edm_takens_web / 'README.md',
        ]
        missing = [str(f.relative_to(product)) for f in edmtakens_web_critical if not f.exists()]
        if missing:
            print(f'  ⚠ edm-takens-web 缺失关键文件 ({len(missing)}): {missing}')
        else:
            print(f'  ✓ edm-takens-web 关键文件齐全 ({len(edmtakens_web_critical)} 项)')

        # 验证科研披露字段在副本中存在 (S1-5 契约)
        disclosure_check_files = [
            dst_edm_takens_web / 'backend' / 'edmtakens' / 'ccm_causality.py',
            dst_edm_takens_web / 'backend' / 'edmtakens' / '_numpy_edm.py',
        ]
        disclosure_fields = {
            'ccm_causality.py': ['is_strict_confirmatory', 'methodology_disclaimer'],
            '_numpy_edm.py': ['effective_lib_sizes', 'out_of_sample_used'],
        }
        for fpath in disclosure_check_files:
            fname = fpath.name
            if not fpath.exists():
                print(f'  ⚠ 科研披露字段检查跳过: {fname} 不存在')
                continue
            content = fpath.read_text(encoding='utf-8')
            for field in disclosure_fields.get(fname, []):
                if f'"{field}"' not in content and f"'{field}'" not in content:
                    print(f'  ⚠ 科研披露字段缺失: {fname}:{field}')
                # 静默通过, 仅在缺失时报告
        print(f'  ✓ 科研披露字段检查完成 (4 字段)')
    else:
        print(f'  跳过: 未找到 edm-takens-web 源码目录 {src_edm_takens_web}')


def _verify_self_contained_integrity():
    """自包含布局完整性验证：检查关键文件存在性。"""
    critical_files = [
        dst_engine / 'health_check.py',
        dst_engine / 'tests' / 'test_skill.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'six_warriors.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'counterfactual_bridge.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'dowhy_auditor.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'run_real_pipeline.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'causallearn_validator.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'presets.py',
        dst_engine / 'examples' / 'counterfactual_hybrid' / 'presets.yaml',
        dst_web / 'server.js',
        dst_web / 'llama_worker.py',
        dst_web / 'public' / 'js' / 'app.js',
        dst_web / 'public' / 'js' / 'render.js',
        dst_web / 'public' / 'js' / 'jobs.js',
        dst_web / 'public' / 'js' / 'sse.js',
        dst_web / 'services' / 'llamaWorker.js',
        dst_web / 'services' / 'analysis.js',
        dst_web / 'routes' / 'analysis.js',
        dst_web / 'routes' / 'jobs.js',
        dst_web / 'middleware' / 'auth.js',
        # ROUND28 新增: EDM-TAKENS 核心库关键文件
        dst_edm_takens / 'src' / 'pipeline.py',
        dst_edm_takens / 'pyproject.toml',
        dst_edm_takens / 'src' / 'ccm_causality.py',
        dst_edm_takens / 'src' / 'sovereign_havok.py',
        dst_edm_takens / 'src' / '_numpy_edm.py',
        dst_edm_takens / 'src' / '_numeric_constants.py',
        dst_edm_takens / 'src' / 'surrogate_test.py',
        dst_edm_takens / 'run_pipeline.py',
        dst_edm_takens / 'run_tests.py',
        # ROUND28 新增: EDM-TAKENS Web 关键文件
        dst_edm_takens_web / 'backend' / 'api.py',
        dst_edm_takens_web / 'backend' / 'sync_check.py',
        dst_edm_takens_web / 'backend' / 'services' / 'summary_builder.py',
        dst_edm_takens_web / 'frontend' / 'src' / 'main.js',
        dst_edm_takens_web / 'frontend' / 'src' / 'style.css',
        dst_edm_takens_web / 'frontend' / 'index.html',
        dst_edm_takens_web / 'docs' / 'ALGORITHM_AUDIT.md',
    ]
    missing = []
    for f in critical_files:
        if not f.exists():
            missing.append(str(f.relative_to(product)))
    duplicate_copy = dst_edm_takens_web / 'backend' / 'edmtakens'
    if duplicate_copy.exists():
        missing.append(str(duplicate_copy.relative_to(product)) + ' (duplicate algorithm copy)')
    source_layout_check = dst_edm_takens_web / 'backend' / 'sync_check.py'
    if not source_layout_check.is_file():
        missing.append('edm-takens-web/backend/sync_check.py is not a file')
    else:
        try:
            check = subprocess.run(
                [sys.executable, str(source_layout_check), '--quiet'],
                cwd=source_layout_check.parent,
                capture_output=True,
                text=True,
                timeout=15,
            )
            if check.returncode != 0:
                missing.append('edm-takens-web/backend/sync_check.py failed: ' + (check.stdout or check.stderr).strip())
        except (OSError, subprocess.TimeoutExpired) as exc:
            missing.append(f'edm-takens-web/backend/sync_check.py could not run: {exc}')
    if missing:
        print(f'  [FAIL] 缺失或违规关键项 ({len(missing)}):')
        for item in missing:
            print(f'    - {item}')
        return False

    print(f'  [OK] 关键文件全部存在且无算法副本 ({len(critical_files)} 项)')
    print(f'  [OK] {check.stdout.strip()}')

    # 检查模型目录
    models_dir = dst_engine / 'models'
    if models_dir.exists():
        model_names = [d.name for d in models_dir.iterdir() if d.is_dir()]
        print(f'  ✓ 模型目录: {len(model_names)} 个模型 ({", ".join(model_names[:3])}...)')
    else:
        print('  ⚠ 模型目录缺失')

    # 检查无运行时产物污染（work/inputs 和 work/outputs 不应过多）
    work_inputs = dst_web / 'work' / 'inputs'
    work_outputs = dst_web / 'work' / 'outputs'
    if work_inputs.exists():
        n_inputs = len(list(work_inputs.iterdir()))
        if n_inputs > 100:
            print(f'  ⚠ work/inputs 历史文件过多: {n_inputs} 项（建议清理）')
        else:
            print(f'  ✓ work/inputs: {n_inputs} 项')
    if work_outputs.exists():
        n_outputs = len(list(work_outputs.iterdir()))
        if n_outputs > 100:
            print(f'  ⚠ work/outputs 历史文件过多: {n_outputs} 项（建议清理）')
        else:
            print(f'  ✓ work/outputs: {n_outputs} 项')
    return True


def copy_product_readme_to_root():
    candidates = (
        src_web / 'work' / 'README_PRODUCT.md',
        _SCRIPT_DIR / 'README_PRODUCT.md',
        _SCRIPT_DIR / 'trace-engine-web' / 'work' / 'README_PRODUCT.md',
    )
    destination = product / 'README.md'
    for source in candidates:
        if source.is_file() and source.resolve() != destination.resolve():
            shutil.copy2(source, destination)
            print(f'  已复制产品 README: {destination}')
            return
    print(f'  跳过产品 README: 未找到 README_PRODUCT.md')


def main():
    print('=== 同步到成品目录 ===')
    print(f'成品目录: {product}')

    if _is_self_contained_target():
        print('\n[自包含源码树] 仅清理直接的临时测试文件并检查完整性。')
        cleanup_self_contained_runtime()
        if not _verify_self_contained_integrity():
            raise SystemExit(1)
        print('\n=== 自包含源码树检查完成 ===')
        return

    cleanup_product_pollution()

    # 1. 迁移已有目标目录的根内容到 trace-engine/
    print('\n[1/5] 迁移现有成品根内容到 trace-engine/')
    copy_existing_root_to_engine()

    # 1.5 复制审计脚本到成品根
    print('\n[1.5/5] 复制审计脚本到成品根')
    copy_audit_scripts_to_root()

    # 2. 用源码覆盖/更新 trace-engine/
    print('\n[2/5] 同步 trace-engine 最新代码')
    for item in src_engine.iterdir():
        target = dst_engine / item.name
        if item.is_dir() and item.name in ('examples', 'references', 'tests'):
            safe_copytree(item, target, engine_ignore)
            print(f'  覆盖: {item.name}')
        elif item.is_file() and item.suffix not in ('.safetensors', '.bin', '.pt', '.ckpt'):
            if target.exists():
                target.unlink()
            shutil.copy2(item, target)
            print(f'  覆盖: {item.name}')

    print('\n[3/5] 同步 TRACE/date 测试数据')
    copy_data_to_engine()

    print('\n[3.5/5] 同步 TRACE/models 训练模型')
    copy_models_to_engine()

    print('\n[3.6/5] 清理 trace-engine 遗留文件')
    remove_legacy_engine_files()

    print('\n[4/5] 同步 trace-engine-web')
    cleanup_web_runtime_artifacts(dst_web)
    safe_copytree(src_web, dst_web, web_ignore, preserve=['node_modules'])
    print(f'  已同步: {dst_web}')

    print('\n[5/5] 清理旧根内容')
    remove_old_root_after_migration()

    print('\n[6/5] 复制独立运行审计脚本与产品 README')
    copy_audit_scripts_to_root()
    copy_product_readme_to_root()
    remove_misplaced_verify_script()

    sync_edm_takens_projects()
    sync_research_reports()

    print('\n=== 同步完成 ===')
    print(f'trace-engine  -> {dst_engine}')
    print(f'trace-engine-web -> {dst_web}')
    print(f'edm-takens    -> {dst_edm_takens}')
    print(f'edm-takens-web -> {dst_edm_takens_web}')
    print(f'研究汇报 -> {product / "研究汇报"}')


def stop_stale_servers():
    """调用 stop_servers.ps1 结束可能锁定成品目录的 stale 服务。"""
    ps1 = src_web / 'stop_servers.ps1'
    if not ps1.exists():
        print('  未找到 stop_servers.ps1，跳过进程清理')
        return
    print('  正在结束可能锁定目录的 stale 服务...')
    try:
        import subprocess
        subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', str(ps1)],
                       check=False, capture_output=True, text=True)
    except Exception as e:
        print(f'  结束 stale 服务时出错: {e}')


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser(description='同步 trace-engine 与 trace-engine-web 到成品目录')
    parser.add_argument('--force-stop', action='store_true',
                        help='同步前先结束可能锁定成品目录的 stale Node 服务')
    parser.add_argument('--product', type=str, default=None,
                        help='成品目录路径（覆盖环境变量 TRACE_PRODUCT_DIR 与自动探测）')
    args = parser.parse_args()
    if args.product:
        configure_product(args.product)
        print(f'[CLI] 使用命令行参数覆盖成品目录: {product}')
    if args.force_stop:
        stop_stale_servers()
    main()
