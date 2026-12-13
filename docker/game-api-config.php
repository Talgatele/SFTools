<?php declare(strict_types=1);

require '/opt/game-api/vendor/autoload.php';

$secret = getenv('SFTOOLS_API_SECRET');
if (strlen($secret) < 32) {
    throw new RuntimeException('SFTOOLS_API_SECRET must contain at least 32 characters.');
}
$publicOrigin = rtrim(getenv('SFTOOLS_PUBLIC_ORIGIN'), '/');
$config = [
    'parameters' => [
        'jwtSecret' => $secret,
        'apiAllowedOrigins' => getenv('SFTOOLS_ORIGIN'),
        'publicApiUrl' => $publicOrigin . '/game-api',
        'oauthCallbackBaseUrl' => $publicOrigin . '/auth/callback',
        'legacyShareSourceUrl' => '',
    ],
    'nettrine.dbal' => [
        'connections' => ['default' => [
            'host' => 'game-db',
            'user' => 'sftools',
            'password' => getenv('SFTOOLS_DB_PASSWORD'),
        ]],
    ],
];

umask(0027);
$template = Nette\Neon\Neon::decode(file_get_contents('/opt/game-api/config/local.template.neon'));
file_put_contents('/opt/game-api/config/local.neon', Nette\Neon\Neon::encode(array_replace_recursive($template, $config), true));
