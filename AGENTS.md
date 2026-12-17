# Dashnote

If available locally, read `~/work/agent-handbook/dashnote/AGENTS.md` first. Serve the static site with `python3 -m http.server 20866 --bind 127.0.0.1 --directory site`. No build is required. With Chrome and `playwright-core` available, run these checks from another terminal at the repository root.

```sh
node tests/dialog-focus.cjs http://127.0.0.1:20866/
node tests/demo-controls.cjs http://127.0.0.1:20866/
```

Pages publishes only `site/` on pushes to `main`. For an authorized rerun, use `gh workflow run deploy-pages.yml --ref main`.
