# PHP upgrade scan

Drop in `composer.json` and `composer.lock` and see what stands between your project and a supported PHP version.

**Use it:** https://lapchenkovbyu.github.io/php-upgrade-scan/

The page runs in your browser and uploads nothing: its content policy blocks every network request. You can also save the page and use it offline.

PHP 8.2 stops getting security fixes on 31 December 2026 ([php.net](https://www.php.net/supported-versions.php)).

## What it tells you

- which locked packages block PHP 8.3, 8.4, 8.5 or 8.6
- which packages only *allow* a version through an open-ended range such as `>=7.2`, which is not proof that they work there
- which packages are marked abandoned
- which framework and PHP extensions the project uses

## What it cannot tell you

It never sees your own code. Removed functions and changed behaviour only show up when you run the code and its tests on the new version.

## Command line

Needs Node.js 18 or newer, no other dependencies.

```
node bin/scan.mjs path/to/project          # text report
node bin/scan.mjs path/to/project --json   # JSON
```

## Development

```
make doctor         # what is available on this machine
make build          # rebuild docs/index.html from src/ and web/
make test           # unit tests
make browser-test   # headless Chrome check of the page
```

Version constraints are compared with results from Composer itself (`tests/fixtures/composer-expected.json`). The known differences are `dev-*` versions, `as` aliases and pre-release suffixes. `tests/fixtures/real` holds composer files of public projects, used only as test data; sources are listed in `SOURCES.md` there.
