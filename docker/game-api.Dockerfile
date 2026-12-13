FROM composer:2 AS composer

FROM php:8.5-apache
RUN apt-get update \
    && apt-get install -y --no-install-recommends git unzip lp-solve \
    && docker-php-ext-install mysqli \
    && a2enmod rewrite \
    && rm -rf /var/lib/apt/lists/*
COPY --from=composer /usr/bin/composer /usr/local/bin/composer
ENV COMPOSER_ALLOW_SUPERUSER=1

WORKDIR /opt/game-api
RUN git init -q \
    && git fetch --depth=1 https://github.com/SatisfactoryTools/ToolsApi.git ec8949ee5b15e5cf66871ed186d7d95cb763c98a \
    && git checkout --detach FETCH_HEAD \
    && rm -rf .git \
    && composer install --no-dev --no-interaction --prefer-dist \
    && mkdir -p log temp www/data \
    && chown www-data:www-data log temp www/data \
    && sed -i '/# static game data/,+3d' www/.htaccess \
    && sed -i "s/if (!\$this->allowedOrigins->allows(\$origin))/if (\$origin !== '' \&\& !\$this->allowedOrigins->allows(\$origin))/" app/Utils/CorsMiddleware.php

WORKDIR /opt/assets-extractor
RUN git init -q \
    && git fetch --depth=1 https://github.com/SatisfactoryTools/AssetsExtractor.git b2cacf7444e9ab12401a3f519affda357feae603 \
    && git checkout --detach FETCH_HEAD \
    && cd orchestrator \
    && apt-get update \
    && apt-get install -y --no-install-recommends libzip-dev \
    && docker-php-ext-install zip \
    && rm -rf /var/lib/apt/lists/* \
    && composer install --no-dev --no-interaction --prefer-dist

WORKDIR /opt/game-api
RUN sed -i 's|DocumentRoot /var/www/html|DocumentRoot /opt/game-api/www|' /etc/apache2/sites-available/000-default.conf \
    && printf '<Directory /opt/game-api/www>\nAllowOverride All\nRequire all granted\n</Directory>\n' > /etc/apache2/conf-enabled/game-api.conf
COPY docker/game-api-config.php docker/import-game-data.php /usr/local/lib/sftools/
COPY docker/game-api-start /usr/local/bin/game-api-start
RUN sed -i 's/\r$//' /usr/local/bin/game-api-start && chmod +x /usr/local/bin/game-api-start
CMD ["game-api-start"]
