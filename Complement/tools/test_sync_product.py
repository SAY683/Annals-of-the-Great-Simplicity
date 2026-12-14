from __future__ import annotations

import importlib.util
import os
import subprocess
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / 'TRACE Engine(EDM-Takens CCM)' / 'sync_product.py'
SPEC = importlib.util.spec_from_file_location('sync_product_under_test', SCRIPT)
sync_product = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(sync_product)


class SyncProductTests(unittest.TestCase):
    def test_portable_audit_ignores_git_excluded_local_runtime_but_rejects_packaged_residue(self):
        audit_path = SCRIPT.parent / 'verify_portable.py'
        spec = importlib.util.spec_from_file_location('verify_portable_under_test', audit_path)
        audit = importlib.util.module_from_spec(spec)
        self.assertIsNotNone(spec and spec.loader)
        spec.loader.exec_module(audit)

        root = Path(__file__).resolve().parents[1] / 'TRACE Engine(EDM-Takens CCM)'
        with patch.object(audit.subprocess, 'run', return_value=type('Result', (), {'returncode': 0})()):
            result = audit.check_no_runtime_artifacts(root)
        self.assertTrue(result['ok'], result['messages'])
        self.assertTrue(any('jobs.sqlite' in message and 'Git 忽略' in message for message in result['messages']))

        with patch.object(audit.subprocess, 'run', return_value=type('Result', (), {'returncode': 1})()):
            result = audit.check_no_runtime_artifacts(root)
        self.assertFalse(result['ok'])
        self.assertTrue(any('jobs.sqlite' in message for message in result['messages']))

    def test_self_contained_main_never_runs_broad_cleanup_or_migration(self):
        with (
            patch.object(sync_product, '_is_self_contained_target', return_value=True),
            patch.object(sync_product, 'cleanup_self_contained_runtime') as clean_runtime,
            patch.object(sync_product, '_verify_self_contained_integrity', return_value=True) as verify,
            patch.object(sync_product, 'cleanup_product_pollution', side_effect=AssertionError),
            patch.object(sync_product, 'remove_old_root_after_migration', side_effect=AssertionError),
        ):
            sync_product.main()

        clean_runtime.assert_called_once_with()
        verify.assert_called_once_with()

    def test_self_contained_integrity_failure_causes_nonzero_exit(self):
        with (
            patch.object(sync_product, '_is_self_contained_target', return_value=True),
            patch.object(sync_product, 'cleanup_self_contained_runtime'),
            patch.object(sync_product, '_verify_self_contained_integrity', return_value=False),
        ):
            with self.assertRaises(SystemExit) as exc:
                sync_product.main()

        self.assertEqual(exc.exception.code, 1)

    def test_missing_model_source_does_not_fall_back_to_current_directory(self):
        sync_product._SKILLS_ROOT = Path('test-root')
        with (
            patch.dict(sync_product.os.environ, {'TRACE_SRC_MODELS': ''}),
            patch.object(Path, 'is_dir', autospec=True, return_value=False),
            patch.object(sync_product.shutil, 'copytree') as copytree,
            patch.object(Path, 'mkdir') as mkdir,
        ):
            sync_product.copy_models_to_engine()

        copytree.assert_not_called()
        mkdir.assert_not_called()

    def test_model_size_mismatch_preserves_existing_model_directories(self):
        source_root = Path('test-source')
        source_models = source_root / 'Models'
        model = source_models / 'model-a'
        source_file = model / 'weights.bin'
        product = Path('test-product')
        engine_target = product / 'trace-engine' / 'Models' / 'model-a'
        root_target = product / 'Models' / 'model-a'
        target_files = {
            engine_target: engine_target / 'weights.bin',
            root_target: root_target / 'weights.bin',
        }
        sync_product._SKILLS_ROOT = source_root
        sync_product.product = product
        sync_product.dst_engine = product / 'trace-engine'

        def is_dir(path):
            return Path(path) in {source_models, model}

        def iterdir(path):
            return iter([model]) if Path(path) == source_models else iter([])

        def rglob(path, pattern):
            path = Path(path)
            if path == model:
                return [source_file]
            for target, target_file in target_files.items():
                if path == target:
                    return [target_file]
            return []

        def stat(path):
            size = 10 if Path(path) == source_file else 11
            return type('Stat', (), {'st_size': size})()

        with (
            patch.dict(sync_product.os.environ, {'TRACE_SRC_MODELS': ''}),
            patch.object(Path, 'is_dir', autospec=True, side_effect=is_dir),
            patch.object(Path, 'iterdir', autospec=True, side_effect=iterdir),
            patch.object(Path, 'exists', autospec=True, side_effect=lambda path: Path(path) in target_files),
            patch.object(Path, 'is_file', autospec=True, return_value=True),
            patch.object(Path, 'rglob', autospec=True, side_effect=rglob),
            patch.object(Path, 'stat', autospec=True, side_effect=stat),
            patch.object(sync_product, '_existing_child_dir', return_value=product / 'trace-engine' / 'Models'),
            patch.object(Path, 'mkdir') as mkdir,
            patch.object(sync_product, 'safe_rmtree') as remove,
            patch.object(sync_product.shutil, 'copytree') as copytree,
        ):
            sync_product.copy_models_to_engine()

        self.assertEqual(mkdir.call_count, 2)
        remove.assert_not_called()
        copytree.assert_not_called()

    def test_research_paper_sync_copies_repository_source_to_external_mirror(self):
        source_root = Path('test-source')
        mirror = Path('test-mirror')
        source = source_root / '研究汇报' / '五大项目算法模型论文.md'
        destination = mirror / '研究汇报' / source.name
        sync_product._SCRIPT_DIR = source_root
        sync_product.product = mirror

        with (
            patch.object(Path, 'is_file', return_value=True),
            patch.object(Path, 'mkdir') as mkdir,
            patch.object(sync_product.shutil, 'copy2') as copy,
        ):
            sync_product.sync_research_reports()

        mkdir.assert_called_once_with(parents=True, exist_ok=True)
        copy.assert_called_once_with(source, destination)

    def test_research_paper_sync_skips_same_path(self):
        root = Path('test-portable')
        sync_product._SCRIPT_DIR = root
        sync_product.product = root

        with (
            patch.object(Path, 'is_file', return_value=True),
            patch.object(sync_product.shutil, 'copy2') as copy,
        ):
            sync_product.sync_research_reports()

        copy.assert_not_called()

    def test_cli_target_configuration_recomputes_all_destinations(self):
        mirror = Path('test-portable')
        sync_product.configure_product(mirror)

        self.assertEqual(sync_product.product, mirror.resolve())
        self.assertEqual(sync_product.dst_engine, mirror.resolve() / 'trace-engine')
        self.assertEqual(sync_product.dst_web, mirror.resolve() / 'trace-engine-web')
        self.assertEqual(sync_product.dst_edm_takens, mirror.resolve() / 'edm-takens')
        self.assertEqual(sync_product.dst_edm_takens_web, mirror.resolve() / 'edm-takens-web')

    def test_product_tree_prunes_dependency_directories(self):
        root = Path('test-portable')
        rows = [
            (str(root), ['trace-engine-web', 'node_modules', '.git'], ['README.md']),
            (str(root / 'trace-engine-web'), ['node_modules', 'work'], ['server.js']),
        ]
        with patch.object(sync_product.os, 'walk', return_value=rows):
            tree = list(sync_product._iter_product_tree())

        self.assertEqual([item[0] for item in tree], [root, root / 'trace-engine-web'])
        self.assertEqual(tree[0][1], ['trace-engine-web'])
        self.assertEqual(tree[1][1], ['work'])

    def test_pollution_cleanup_only_targets_product_tree(self):
        product = Path('test-portable')
        internal_meta = product / 'Docs' / 'META_THINKING'
        external_meta = product.parent / 'Docs' / 'META_THINKING'
        sync_product.product = product
        removed = []

        with (
            patch.object(Path, 'is_dir', autospec=True, side_effect=lambda path: Path(path) == internal_meta),
            patch.object(Path, 'rglob', return_value=[]),
            patch.object(sync_product, '_iter_product_tree', return_value=[]),
            patch.object(sync_product, 'safe_rmtree', side_effect=lambda path: removed.append(Path(path))),
        ):
            sync_product.cleanup_product_pollution()

        self.assertEqual(removed, [internal_meta])
        self.assertNotIn(external_meta, removed)


if __name__ == '__main__':
    unittest.main()
