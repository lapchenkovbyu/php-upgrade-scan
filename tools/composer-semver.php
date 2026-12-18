<?php
// Reference check: asks Composer's own semver library whether constraints allow versions.
// Usage: php tools/composer-semver.php /path/to/composer.phar < input.json > output.json
// input: {"constraints":[...],"versions":[...]}   output: {constraint: {version: true|false|null}} (null = Composer rejects the constraint)
// Loads the already-installed composer phar as a library. Installs nothing, makes no network calls.
if ($argc < 2) { fwrite(STDERR, "usage: php composer-semver.php composer.phar < input.json\n"); exit(2); }
require 'phar://' . $argv[1] . '/vendor/autoload.php';
use Composer\Semver\Semver;
use Composer\Semver\VersionParser;
$in = json_decode(stream_get_contents(STDIN), true);
$parser = new VersionParser();
$out = [];
foreach ($in['constraints'] as $c) {
    $row = [];
    try { $parser->parseConstraints($c); $ok = true; } catch (\Throwable $e) { $ok = false; }
    foreach ($in['versions'] as $v) { $row[$v] = $ok ? Semver::satisfies($v, $c) : null; }
    $out[$c] = $row;
}
echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES), "\n";
