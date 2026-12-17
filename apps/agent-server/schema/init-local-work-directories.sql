-- Fresh local PGlite/SQLite databases only. Only the offline configuration command supplies $1.
INSERT INTO server_work_directories (dir_type_code, directory_path) VALUES
  ('project-root-dir', COALESCE($1, '/Users/yuwujian/svr')),
  ('skill_repo_dir', $2 || '/skills_cache'),
  ('plugin_repo_dir', $2 || '/plugins_cache');
