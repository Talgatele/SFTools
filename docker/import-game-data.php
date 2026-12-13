<?php declare(strict_types=1);

use App\Docs\DocsParser;
use App\Publish\ReferenceRewriter;
use Symfony\Component\Process\Process;

require '/opt/assets-extractor/orchestrator/vendor/autoload.php';

[, $docs, $build, $version] = array_pad($argv, 4, null);
if ($argc < 3 || $argc > 4 || !is_readable($docs ?? '') || !preg_match('/^[0-9]+$/D', $build ?? '')
    || ($version !== null && !preg_match('/^[0-9]+(?:\.[0-9]+){1,3}$/D', $version))) {
    fwrite(STDERR, "Usage: php /usr/local/lib/sftools/import-game-data.php <en-US.json> <Steam build ID> [game version]\n");
    exit(2);
}

$parser = new DocsParser();
$rewriter = new ReferenceRewriter();
$work = sys_get_temp_dir() . '/sftools-import-' . bin2hex(random_bytes(8));
$versions = '/opt/game-api/www/data/versions';
try {
    foreach (['' => ['--no-ficsmas'], '-ficsmas' => []] as $suffix => $flags) {
        $export = $parser->parse($docs, $work, $flags);
        $rewriter->rewrite($export, [], "$work/stable-$build$suffix.json");
    }
    if (!is_dir($versions) && !mkdir($versions, 0775, true) && !is_dir($versions)) {
        throw new RuntimeException("Cannot create $versions");
    }
    $lock = fopen("$versions/.import.lock", 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        throw new RuntimeException('Cannot lock the game data directory for import.');
    }
    foreach (['', '-ficsmas'] as $suffix) {
        $name = "stable-$build$suffix.json";
        $staged = "$versions/.$name." . basename($work);
        if (!copy("$work/$name", $staged) || !rename($staged, "$versions/$name")) {
            throw new RuntimeException("Cannot install $name");
        }
    }
    $publish = new Process([
        PHP_BINARY, 'bin/console', 'publish', "--buildId=$build",
        '--branch=stable', '--skip-world-data',
        ...($version === null ? [] : ["--game-version=$version"]),
    ], '/opt/game-api');
    $publish->setTimeout(120);
    $result = $publish->run(static fn ($type, $buffer) => fwrite($type === Process::ERR ? STDERR : STDOUT, $buffer));
} finally {
    if (is_dir($work)) {
        $files = new RecursiveIteratorIterator(
            new RecursiveDirectoryIterator($work, FilesystemIterator::SKIP_DOTS),
            RecursiveIteratorIterator::CHILD_FIRST,
        );
        foreach ($files as $file) {
            $file->isDir() ? rmdir($file->getPathname()) : unlink($file->getPathname());
        }
        rmdir($work);
    }
}
exit($result);
