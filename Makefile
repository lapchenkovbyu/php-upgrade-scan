# PHP upgrade readiness scan: setup and run entry point.
# Works on Linux, macOS and Windows (Git Bash or WSL). Needs Node.js 18+ and nothing else:
# the project has no dependencies and `make setup` installs nothing.

NODE ?= node
PORT ?= 8080
DIR  ?= .
PIDFILE := .serve.pid

.PHONY: help setup build start stop test doctor scan compare browser-test clean

help:
	@echo "make setup         check tools and build docs/index.html (installs nothing)"
	@echo "make start         build, then serve docs/ on http://127.0.0.1:$(PORT)/ in the background"
	@echo "make stop          stop that server"
	@echo "make test          run all node:test tests"
	@echo "make doctor        report what is available on this machine"
	@echo "make scan DIR=...  scan a directory holding composer.json and composer.lock (add JSON=1 for json)"
	@echo "make compare       regenerate the Composer comparison table (needs php + composer)"
	@echo "make browser-test  headless Chrome check of the page (needs Chrome or Chromium)"

setup: doctor build
	@echo "Setup done. Try: make test, make start"

build:
	@$(NODE) bin/build-page.mjs

start: build
	@if [ -f $(PIDFILE) ] && kill -0 "$$(cat $(PIDFILE))" 2>/dev/null; then echo "Already running (pid $$(cat $(PIDFILE)))."; \
	else PORT=$(PORT) $(NODE) tools/serve.mjs & echo $$! > $(PIDFILE); sleep 1; \
	echo "Scan page:  http://127.0.0.1:$(PORT)/"; echo "Stop with: make stop"; fi

stop:
	@if [ -f $(PIDFILE) ]; then kill "$$(cat $(PIDFILE))" 2>/dev/null && echo "Stopped." || echo "Was not running."; rm -f $(PIDFILE); else echo "Not running."; fi

test:
	@$(NODE) --test tests/*.test.mjs

scan:
	@$(NODE) bin/scan.mjs "$(DIR)" $(if $(JSON),--json,)

compare:
	@$(NODE) tools/gen-composer-expected.mjs && $(NODE) --test tests/constraints.test.mjs

browser-test: build
	@$(NODE) tools/browser-check.mjs

doctor:
	@echo "== required =="
	@command -v $(NODE) >/dev/null 2>&1 || { echo "MISSING: node (install Node.js 18 or newer)"; exit 1; }
	@v=$$($(NODE) -p "process.versions.node.split('.')[0]"); \
	  if [ "$$v" -ge 18 ]; then echo "ok: node $$($(NODE) -v)"; else echo "TOO OLD: node $$($(NODE) -v), need 18+"; exit 1; fi
	@echo "== optional =="
	@command -v php >/dev/null 2>&1 && echo "ok: $$(php -v | head -1)" || echo "none: php (only needed for make compare)"
	@command -v composer >/dev/null 2>&1 && echo "ok: $$(composer --version --no-ansi 2>/dev/null | head -1)" || echo "none: composer (only needed for make compare)"
	@$(NODE) -e "process.exit(typeof WebSocket==='function'?0:1)" && echo "ok: WebSocket in node (browser-test)" || echo "none: node WebSocket (browser-test needs Node 22+)"
	@for c in google-chrome google-chrome-stable chromium chromium-browser chrome; do if command -v $$c >/dev/null 2>&1; then echo "ok: browser $$c"; found=1; break; fi; done; [ -n "$$found" ] || echo "none: Chrome/Chromium (only needed for make browser-test)"
	@$(NODE) bin/build-page.mjs --check >/dev/null 2>&1 && echo "ok: docs/index.html is up to date" || echo "note: docs/index.html is stale, run make build"

clean:
	@rm -f $(PIDFILE)
