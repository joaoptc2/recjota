import { describe, expect, it } from 'vitest';
import {
  parseMetaJson,
  permissionsFrom,
  profileFromApi,
  usageBucketsAbove,
} from '@/server/integrations/instagram/client';
import { AccountType } from '@/shared/enums/account-type';

// Leitura das respostas da Meta (InstagramProfile.php, InstagramClient.php: INSTAGRAM-045,
// INSTAGRAM-203, INSTAGRAM-359, INSTAGRAM-361, INSTAGRAM-382).

describe('profileFromApi (InstagramProfile::fromApi)', () => {
  it('external_id = user_id (conta profissional), senão id; campos ausentes ficam nulos', () => {
    expect(
      profileFromApi({
        id: '9010384112255891',
        user_id: '17841405793187218',
        username: 'loja',
        name: 'Loja',
        account_type: 'BUSINESS',
        profile_picture_url: 'https://cdn/foto.jpg',
      }),
    ).toEqual({
      id: '9010384112255891',
      igUserId: '17841405793187218',
      username: 'loja',
      name: 'Loja',
      accountType: AccountType.Business,
      profilePictureUrl: 'https://cdn/foto.jpg',
    });
    expect(profileFromApi({ id: '42' })).toEqual({
      id: '42',
      igUserId: '42',
      username: null,
      name: null,
      accountType: AccountType.Business,
      profilePictureUrl: null,
    });
  });

  it('account_type com "creator" (MEDIA_CREATOR, Creator) é Creator; qualquer outro, Business', () => {
    expect(profileFromApi({ id: '1', account_type: 'MEDIA_CREATOR' }).accountType).toBe(
      AccountType.Creator,
    );
    expect(profileFromApi({ id: '1', account_type: 'Creator' }).accountType).toBe(
      AccountType.Creator,
    );
    expect(profileFromApi({ id: '1', account_type: 'PERSONAL' }).accountType).toBe(
      AccountType.Business,
    );
  });
});

describe('ids e permissões da Meta', () => {
  it('inteiros acima de 2^53 viram texto exato; os seguros continuam número', () => {
    const parsed = parseMetaJson('{"user_id": 9010384112255891, "expires_in": 5183944}') as {
      user_id: unknown;
      expires_in: unknown;
    };
    expect(parsed.user_id).toBe('9010384112255891');
    expect(parsed.expires_in).toBe(5183944);
  });

  it('permissions em texto separado por vírgula ou em lista, sem vazios', () => {
    expect(permissionsFrom('instagram_business_basic,instagram_business_content_publish')).toEqual([
      'instagram_business_basic',
      'instagram_business_content_publish',
    ]);
    expect(permissionsFrom(['instagram_business_basic', ''])).toEqual(['instagram_business_basic']);
    expect(permissionsFrom(undefined)).toEqual([]);
  });

  it('permissões aparadas: ", " não deixa escopo com espaço na frente (no Laravel deixava)', () => {
    expect(
      permissionsFrom(' instagram_business_basic , instagram_business_content_publish,, '),
    ).toEqual(['instagram_business_basic', 'instagram_business_content_publish']);
    expect(permissionsFrom([' instagram_business_basic', '  '])).toEqual([
      'instagram_business_basic',
    ]);
  });

  it('permissões sem NUL, sem os demais controles e sem os de direção; o que sobra vazio sai', () => {
    expect(
      permissionsFrom(
        'instagram_business_\u0000basic\u202e,\u0000\u200f,\tinstagram_business_content_publish\n',
      ),
    ).toEqual(['instagram_business_basic', 'instagram_business_content_publish']);
    expect(permissionsFrom(['x\u0000y\u2066', '\u0000'])).toEqual(['xy']);
  });

  it('buckets de uso: só call_count/total_time/total_cputime acima de 80, com o caminho em pontos', () => {
    expect(
      usageBucketsAbove({
        '17841405793187218': [
          {
            type: 'instagram',
            call_count: 85,
            total_time: 80,
            estimated_time_to_regain_access: 90,
          },
        ],
      }),
    ).toEqual({ '17841405793187218.0.call_count': 85 });
    expect(usageBucketsAbove({ raw: 'texto' })).toEqual({});
  });
});
