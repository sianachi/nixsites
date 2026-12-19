import { optional, parseAddress, required } from '../worker/config.ts';

/**
 * What the serving process reads from its environment, checked once at startup.
 *
 * The server gets only published objects, from a read-only mount or a scoped bucket credential.
 */
export interface S3Config {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly accessKey: string;
  readonly secretKey: string;
}

export interface ServeConfig {
  readonly address: { readonly host: string; readonly port: number };
  readonly storage: { provider: 'local'; path: string } | { provider: 's3'; s3: S3Config };
  /** Lowercase, no leading dot. Its subdomains are looked up, its apex is refused; other hosts need a host manifest. */
  readonly allowedSuffix: string;
  /**
   * Set on an instance sharing the sites domain one label deep (for example `-home`): only hosts
   * `<label><suffix>.<allowedSuffix>` count as its own default hostnames. Empty when unset.
   */
  readonly defaultLabelSuffix: string;
}

export function readServeConfig(env: NodeJS.ProcessEnv): ServeConfig {
  const suffix = required(env, 'NIX_SITES_ALLOWED_SUFFIX')
    .toLowerCase()
    .replace(/^\.+|\.+$/g, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(suffix)) {
    throw new Error('NIX_SITES_ALLOWED_SUFFIX must be a domain name such as sites.example.com.');
  }
  const labelSuffix = optional(env, 'NIX_SITES_DEFAULT_LABEL_SUFFIX', '');
  if (
    labelSuffix !== '' &&
    (labelSuffix.length > 21 || !/^-[a-z0-9](-?[a-z0-9]){1,19}$/.test(labelSuffix))
  ) {
    throw new Error(
      'NIX_SITES_DEFAULT_LABEL_SUFFIX must be a hyphen and a short lowercase label such as -home.',
    );
  }
  const address = parseAddress(env.NIX_SITES_SERVE_ADDRESS ?? ':8400');
  const common = { address, allowedSuffix: suffix, defaultLabelSuffix: labelSuffix };
  const provider = optional(env, 'NIX_STORAGE_PROVIDER', 's3');
  if (provider === 'local') {
    return { ...common, storage: { provider, path: required(env, 'NIX_SITES_OBJECT_PATH') } };
  }
  if (provider !== 's3') throw new Error('Unknown NIX_STORAGE_PROVIDER.');
  const endpoint = required(env, 'NIX_SITES_S3_ENDPOINT');
  try {
    new URL(endpoint);
  } catch {
    throw new Error('NIX_SITES_S3_ENDPOINT must be an absolute URL.');
  }
  return {
    ...common,
    storage: {
      provider,
      s3: {
        endpoint: endpoint.replace(/\/+$/, ''),
        region: optional(env, 'NIX_SITES_S3_REGION', 'us-east-1'),
        bucket: required(env, 'NIX_SITES_S3_BUCKET'),
        accessKey: required(env, 'NIX_SITES_S3_ACCESS_KEY'),
        secretKey: required(env, 'NIX_SITES_S3_SECRET_KEY'),
      },
    },
  };
}
