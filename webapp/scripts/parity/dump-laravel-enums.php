<?php

/**
 * Exporta, em JSON, tudo o que os enums do Laravel (../app/Support/Enums)
 * respondem: casos, rótulos, todos os métodos sem argumento caso a caso,
 * métodos estáticos, a matriz Permission::forRole() e CloudProvider::fromSlug().
 *
 * O resultado fica versionado em tests/fixtures/laravel/enums.json e é a
 * referência do teste de paridade dos enums TypeScript (src/shared/enums).
 * Regerar depois de mudar um enum no Laravel:
 *
 *   php scripts/parity/dump-laravel-enums.php > tests/fixtures/laravel/enums.json
 *
 * Não precisa do vendor/ do Laravel: carrega os arquivos dos enums direto e
 * simula config() com ../config/agency.php.
 */

declare(strict_types=1);

namespace {
    use App\Support\Enums\CloudProvider;
    use App\Support\Enums\Permission;
    use App\Support\Enums\RoleName;

    $root = dirname(__DIR__, 3);

    function env(string $key, mixed $default = null): mixed
    {
        return $default;
    }

    function public_path(string $path = ''): string
    {
        return '/public/'.$path;
    }

    function storage_path(string $path = ''): string
    {
        return '/storage/'.$path;
    }

    function config(string $key, mixed $default = null): mixed
    {
        static $agency = null;
        $agency ??= require dirname(__DIR__, 3).'/config/agency.php';
        $parts = explode('.', $key);
        if (array_shift($parts) !== 'agency') {
            return $default;
        }
        $value = $agency;
        foreach ($parts as $part) {
            if (! is_array($value) || ! array_key_exists($part, $value)) {
                return $default;
            }
            $value = $value[$part];
        }

        return $value;
    }

    require $root.'/app/Support/Exceptions/InvalidStateTransition.php';
    $files = glob($root.'/app/Support/Enums/*.php');
    sort($files);
    foreach ($files as $file) {
        require $file;
    }

    $normalize = function (mixed $value) use (&$normalize): mixed {
        if ($value instanceof BackedEnum) {
            return $value->value;
        }
        if (is_array($value)) {
            return array_map($normalize, array_values($value));
        }

        return $value;
    };

    $out = [];
    foreach ($files as $file) {
        $short = basename($file, '.php');
        $class = 'App\\Support\\Enums\\'.$short;
        $ref = new ReflectionEnum($class);

        $entry = ['cases' => [], 'methods' => [], 'static' => []];
        foreach ($ref->getCases() as $case) {
            $entry['cases'][$case->getName()] = $case->getBackingValue();
        }

        $methods = $ref->getMethods(ReflectionMethod::IS_PUBLIC);
        usort($methods, fn ($a, $b) => strcmp($a->getName(), $b->getName()));
        foreach ($methods as $method) {
            if ($method->getDeclaringClass()->getName() !== $class) {
                continue;
            }
            if (in_array($method->getName(), ['cases', 'from', 'tryFrom'], true)) {
                continue;
            }
            if ($method->getNumberOfRequiredParameters() !== 0) {
                continue;
            }
            if ($method->isStatic()) {
                $entry['static'][$method->getName()] = $normalize($method->invoke(null));

                continue;
            }
            $perCase = [];
            foreach ($class::cases() as $case) {
                $perCase[$case->value] = $normalize($method->invoke($case));
            }
            $entry['methods'][$method->getName()] = $perCase;
        }

        // Mapas vazios saem como {} (não []) no JSON.
        $entry['methods'] = (object) $entry['methods'];
        $entry['static'] = (object) $entry['static'];
        $out[$short] = $entry;
    }

    // Métodos com argumento que entram na paridade.
    $forRole = [];
    foreach (RoleName::cases() as $role) {
        $forRole[$role->value] = $normalize(Permission::forRole($role));
    }
    $out['Permission']['forRole'] = $forRole;
    $fromSlug = [];
    foreach (['google', 'microsoft', 'dropbox', 'Google'] as $slug) {
        $fromSlug[$slug] = CloudProvider::fromSlug($slug)?->value;
    }
    $out['CloudProvider']['fromSlug'] = $fromSlug;

    echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), "\n";
}
