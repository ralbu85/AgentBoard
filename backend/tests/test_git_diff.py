import asyncio
import os
import subprocess

from backend import config, routes_file


def git(repo, *args):
    subprocess.run(["git", "-C", str(repo), "-c", "user.email=t@t", "-c", "user.name=t", *args],
                   check=True, capture_output=True)


def diff(path):
    return asyncio.run(routes_file.git_diff(str(path)))


def test_a_folder_shows_its_changes_and_new_files_relative_to_it(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    repo = tmp_path / 'repo'
    (repo / 'sub').mkdir(parents=True)
    (repo / 'notes.qmd').write_text('---\ntitle: x\n---\nbody\n')
    (repo / 'sub' / 'kept.txt').write_text('one\n')
    (repo / '.gitignore').write_text('*.log\n')
    git(repo, 'init', '-q'); git(repo, 'add', '.'); git(repo, 'commit', '-qm', 'start')

    (repo / 'notes.qmd').write_text('title: x\n---\nbody\n')        # front matter's first --- removed
    (repo / 'sub' / 'kept.txt').write_text('one\ntwo\n')
    (repo / 'sub' / '새 파일.txt').write_text('안녕\n끝')            # no newline at the end
    (repo / 'sub' / 'run.log').write_text('ignored')
    (repo / 'sub' / 'big.csv').write_text('x' * (routes_file._NEW_FILE_BYTES + 1))
    (repo / 'sub' / 'blob.bin').write_bytes(b'\0\1\2')
    (tmp_path / 'secret.txt').write_text('outside')
    os.symlink(tmp_path / 'secret.txt', repo / 'sub' / 'link')

    whole = diff(repo)
    assert whole['isRepo'] and not whole['truncated']
    assert '@@\n----\n title: x\n' in whole['diff']                     # the removed `---` line
    assert 'diff --git a/sub/kept.txt b/sub/kept.txt' in whole['diff']

    sub = diff(repo / 'sub')['diff']
    assert 'notes.qmd' not in sub                                      # outside the folder
    assert 'diff --git a/kept.txt b/kept.txt' in sub and '+two\n' in sub
    assert ('diff --git a/새 파일.txt b/새 파일.txt\nnew file mode 100644\n--- /dev/null\n+++ b/새 파일.txt\n'
            '@@ -0,0 +1,2 @@\n+안녕\n+끝\n\\ No newline at end of file\n') in sub
    assert 'run.log' not in sub
    assert 'diff --git a/big.csv b/big.csv\nnew file mode 100644\n(새 파일' in sub
    assert 'Binary files /dev/null and b/blob.bin differ' in sub
    assert 'new file mode 120000' in sub and f'+{tmp_path / "secret.txt"}\n' in sub and 'outside' not in sub

    one = diff(repo / 'sub' / '새 파일.txt')['diff']
    assert one.startswith('diff --git a/새 파일.txt') and 'kept.txt' not in one


def test_a_repository_without_a_commit_and_too_many_new_files(tmp_path, monkeypatch):
    monkeypatch.setattr(config, 'ALLOWED_ROOTS', [tmp_path])
    repo = tmp_path / 'fresh'
    repo.mkdir()
    git(repo, 'init', '-q')
    (repo / 'staged.py').write_text('print(1)\n')
    git(repo, 'add', 'staged.py')
    result = diff(repo)
    assert 'diff --git a/staged.py b/staged.py' in result['diff'] and '+print(1)' in result['diff']

    for i in range(routes_file._NEW_FILES_MAX + 1):
        (repo / f'n{i:02}.txt').write_text(f'{i}\n')
    many = diff(repo)
    assert many['truncated']
    assert many['diff'].count('+++ b/n') == routes_file._NEW_FILES_MAX
