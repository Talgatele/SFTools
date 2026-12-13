<?php declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    exit(1);
}

$arguments = array_slice($argv, 1);
$apply = ($arguments[0] ?? null) === '--apply';
if ($apply) array_shift($arguments);

try {
    $directory = getenv('SFTOOLS_DATA_DIR') ?: '/var/lib/sftools';
    $path = $directory . '/library.sqlite';
    if (!is_file($path)) throw new RuntimeException('The plan-library database does not exist.');
    $db = new PDO('sqlite:' . $path, null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
    $db->exec('PRAGMA busy_timeout = 5000');
    $prefix = 'sftools.plans.';

    if ($arguments === ['--list'] && !$apply) {
        foreach ($db->query("SELECT key, value FROM documents WHERE key LIKE 'sftools.plans.%' AND value IS NOT NULL ORDER BY key") as $row) {
            $store = json_decode($row['value'], true, flags: JSON_THROW_ON_ERROR);
            printf("%s  %d plans, %d folders\n", substr($row['key'], strlen($prefix)), count($store['plans']), count($store['folders']));
        }
        exit;
    }

    $versions = json_decode(file_get_contents('http://game-api/v1/versions'), true, flags: JSON_THROW_ON_ERROR);
    $targets = array_column(array_filter($versions, static fn ($v) => $v['official'] && !$v['experimental']), 'id', 'slug');
    $mappings = [];
    foreach ($arguments as $argument) {
        [$source, $slug] = array_pad(explode('=', $argument, 2), 2, '');
        if (!preg_match('/\A[A-Za-z0-9_.:-]{1,160}\z/', $source) || !isset($targets[$slug])
            || in_array($source, $targets, true) || isset($mappings[$source])) {
            throw new RuntimeException("Invalid mapping: $argument");
        }
        $mappings[$source] = $targets[$slug];
    }
    if ($mappings === []) {
        throw new RuntimeException('Use --list or [--apply] OLD_VERSION_ID=NEW_STABLE_SLUG [...]');
    }

    // Keep the source documents and merge only identical or disjoint IDs into the destination.
    // An overlapping edit aborts the entire operation, including migrations for the other variant.
    $db->exec($apply ? 'BEGIN IMMEDIATE' : 'BEGIN');
    $select = $db->prepare('SELECT value, revision FROM documents WHERE key = ?');
    $save = $db->prepare('INSERT INTO documents (key,value,revision) VALUES (?,?,1)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, revision=documents.revision+1');
    $read = static function (string $id) use ($select, $prefix): array|false {
        $select->execute([$prefix . $id]);
        $row = $select->fetch(PDO::FETCH_ASSOC);
        $select->closeCursor();
        return $row;
    };
    $results = [];
    foreach ($mappings as $source => $target) {
        $row = $read($source);
        if ($row === false || $row['value'] === null) throw new RuntimeException("Missing source document: $source");
        if (!isset($results[$target])) {
            $current = $read($target);
            if ($current !== false && $current['value'] === null) throw new RuntimeException("Destination was deleted: $target");
            $existing = $current === false ? null : json_decode($current['value'], flags: JSON_THROW_ON_ERROR);
            $results[$target] = ['before' => $existing, 'after' => $existing ? clone $existing : null];
        }

        $incoming = json_decode($row['value'], flags: JSON_THROW_ON_ERROR);
        $destination = $results[$target]['after'] ?? (object) ['plans' => [], 'folders' => []];
        if (count(array_diff(array_keys(get_object_vars($incoming)), ['plans', 'folders'])) > 0) {
            throw new RuntimeException("Unrecognized fields in source document: $source");
        }
        $ids = [];
        foreach (['plans', 'folders'] as $collection) {
            foreach ($destination->$collection as $entry) $ids[$entry->id] = [$collection, $entry];
        }
        foreach (['plans', 'folders'] as $collection) {
            foreach ($incoming->$collection as $entry) {
                if (!isset($ids[$entry->id])) {
                    $ids[$entry->id] = [$collection, $entry];
                    $destination->{$collection}[] = $entry;
                } elseif (json_encode($ids[$entry->id], JSON_THROW_ON_ERROR)
                    !== json_encode([$collection, $entry], JSON_THROW_ON_ERROR)) {
                    throw new RuntimeException("Conflicting $collection entry $entry->id in destination $target");
                }
            }
        }
        $results[$target]['after'] = $destination;
    }
    foreach ($results as $target => ['before' => $before, 'after' => $after]) {
        $plans = count($after->plans) - count($before->plans ?? []);
        $folders = count($after->folders) - count($before->folders ?? []);
        if ($apply && ($plans || $folders)) {
            $save->execute([$prefix . $target, json_encode($after, JSON_THROW_ON_ERROR)]);
        }
        printf("%s: %d plans and %d folders to add\n", $target, $plans, $folders);
    }
    $db->exec('COMMIT');
    echo $apply ? "Migration committed. Source documents retained.\n" : "Dry run. Pass --apply to save the changes.\n";
} catch (Throwable $failure) {
    fwrite(STDERR, $failure->getMessage() . PHP_EOL);
    exit(1);
}
