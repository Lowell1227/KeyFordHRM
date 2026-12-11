import { ConfigService } from '@nestjs/config';
import { DingtalkService } from './dingtalk.service';

function createConfigService() {
  return {
    get: jest.fn((key: string) => {
      const map: Record<string, string> = {
        DINGTALK_APP_KEY: 'ding-test-app-key',
        DINGTALK_APP_SECRET: 'ding-test-app-secret',
        DINGTALK_AGENT_ID: '123456',
        DINGTALK_CORP_ID: 'corp-test',
      };
      return map[key];
    }),
  } as unknown as ConfigService;
}

function mockJsonResponse(data: unknown, ok = true, status = 200, statusText = 'OK') {
  return {
    ok,
    status,
    statusText,
    json: jest.fn().mockResolvedValue(data),
  } as any;
}

describe('DingtalkService', () => {
  let service: DingtalkService;
  let fetchMock: jest.Mock;

  beforeEach(() => {
    service = new DingtalkService(createConfigService());
    fetchMock = jest.fn();
    global.fetch = fetchMock as any;
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('does not reuse tokens after rotating a secret under the same AppKey', async () => {
    let secret = 'first-private-value';
    service = new DingtalkService({ get: (key: string) => key === 'DINGTALK_APP_SECRET' ? secret : key === 'DINGTALK_APP_KEY' ? 'same-app' : undefined } as ConfigService);
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'first-token' }))
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'second-token' }));
    expect(await service.getAccessToken()).toBe('first-token');
    secret = 'second-private-value';
    expect(await service.getAccessToken()).toBe('second-token');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps notification agent and credentials from one identity across async token acquisition', async () => {
    let version = 1;
    const values = { DINGTALK_APP_KEY: 'app-', DINGTALK_APP_SECRET: 'secret-', DINGTALK_AGENT_ID: 'agent-', DINGTALK_CORP_ID: 'corp-' };
    service = new DingtalkService({ get: (key: string) => values[key] ? values[key] + version : undefined } as ConfigService);
    fetchMock.mockImplementationOnce(async () => { version = 2; return mockJsonResponse({ errcode: 0, access_token: 'v1-token' }); })
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0 }));
    await service.sendWorkNotification('u', 'title', 'body');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).agent_id).toBe('agent-1');
  });

  it('does not send a makeup reminder after its scope expires during token acquisition', async () => {
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'fictional-token' }));
    const result = await service.sendAttendanceMakeupNotification('fictional-user', 'title', 'body', 'https://oa.dingtalk.com/fictional', async () => false);
    expect(result).toEqual({ status: 'cancelled' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ errcode: 60011 }, true, 200, { status: 'failed' }],
    [{ errcode: 20 }, false, 503, { status: 'unknown' }],
    [{ errcode: 0, task_id: Number.MAX_SAFE_INTEGER + 4 }, true, 200, { status: 'unknown' }],
    [{ errcode: 0, task_id: '9007199254740999' }, true, 200, { status: 'accepted', taskId: '9007199254740999' }],
  ] as const)('classifies a makeup reminder response without marking an uncertain receipt delivered (%j)', async (response, ok, status, expected) => {
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'fictional-token' }))
      .mockResolvedValueOnce(mockJsonResponse(response, ok, status));
    const result = await service.sendAttendanceMakeupNotification('fictional-user', 'title', 'body', 'https://oa.dingtalk.com/fictional', async () => true);
    expect(result).toEqual(expected);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).msg.action_card.single_title).toBe('申请补卡');
  });

  it('does not expose raw upstream errors containing credentials', async () => {
    fetchMock.mockRejectedValueOnce(new Error('private-upstream-value'));
    await expect(service.getAccessToken()).rejects.not.toThrow('private-upstream-value');
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ message: 'private-upstream-value' }, false));
    await expect(service.getAuthCodeUnionId('code', 'oauth')).rejects.not.toThrow('private-upstream-value');
  });

  it('fetchDepartments 应解析 result 直接数组', async () => {
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'corp-token', expires_in: 7200 }))
      .mockResolvedValueOnce(
        mockJsonResponse({
          errcode: 0,
          result: [{ dept_id: 1001, name: '项目中心', parent_id: 1 }],
        }),
      )
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0, result: [] }));

    const depts = await service.fetchDepartments();

    expect(depts).toEqual([{ dept_id: 1001, name: '项目中心', parent_id: 1 }]);
  });
  it('propagates a caller deadline to token and user-detail fetches', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'synthetic-token', expires_in: 7200 }))
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0, result: { userid: 'staff', unionid: 'union', name: 'synthetic' } }));
    await (service.fetchUserDetail as any)('staff', undefined, controller.signal);
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
    expect(fetchMock.mock.calls[1][1]?.signal).toBe(controller.signal);
  });

  it('fetchUserDetail 应返回用户详情中的直属主管', async () => {
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'corp-token', expires_in: 7200 }))
      .mockResolvedValueOnce(
        mockJsonResponse({
          errcode: 0,
          result: {
            userid: 'u10',
            unionid: 'union10',
            name: '员工甲',
            dept_id_list: [10],
            manager_userid: 'u20',
          },
        }),
      );

    const user = await service.fetchUserDetail('u10');

    expect(user.manager_userid).toBe('u20');
    expect(fetchMock.mock.calls[1][0]).toContain('topapi/v2/user/get');
  });

  it('getAuthCodeUnionId 应使用 OAuth 授权码换取用户 token 和 unionId', async () => {
    fetchMock
      .mockResolvedValueOnce(
        mockJsonResponse({
          accessToken: 'user-access-token',
          refreshToken: 'refresh-token',
          expireIn: 7200,
          corpId: 'corp-test',
        }),
      )
      .mockResolvedValueOnce(
        mockJsonResponse({
          unionId: 'union-from-oauth',
          nick: '测试用户',
        }),
      );

    const unionId = await service.getAuthCodeUnionId('oauth-code', 'oauth');

    expect(unionId).toBe('union-from-oauth');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.dingtalk.com/v1.0/oauth2/userAccessToken');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      clientId: 'ding-test-app-key',
      clientSecret: 'ding-test-app-secret',
      code: 'oauth-code',
      grantType: 'authorization_code',
    });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.dingtalk.com/v1.0/contact/users/me');
    expect(fetchMock.mock.calls[1][1].headers).toMatchObject({
      'x-acs-dingtalk-access-token': 'user-access-token',
    });
  });

  it('reports only safe OAuth profile failure metadata while preserving the public error', async () => {
    const warning = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ accessToken: 'private-user-token', corpId: 'corp-test' }))
      .mockResolvedValueOnce(mockJsonResponse({ code: 'Forbidden.AccessDenied.AccessTokenPermissionDenied',
        requestId: '90c01632-1b2d-48c1-8edc-210b687fa972', message: 'private-message-and-personal-data', accessToken: 'private-user-token' }, false, 403));
    await expect(service.getAuthCodeUnionId('private-auth-code', 'oauth')).rejects.toThrow('钉钉获取登录用户信息失败，请检查平台权限');
    expect(warning).toHaveBeenCalledTimes(1);
    const recorded = JSON.stringify(warning.mock.calls);
    expect(recorded).toContain('stage=profile');
    expect(recorded).toContain('status=403');
    expect(recorded).toContain('Forbidden.AccessDenied.AccessTokenPermissionDenied');
    expect(recorded).toContain('90c01632-1b2d-48c1-8edc-210b687fa972');
    expect(recorded).not.toMatch(/private-|ding-test-app-secret/);
  });

  it('omits malformed error identifiers and raw token failure content', async () => {
    const warning = jest.spyOn((service as any).logger, 'warn').mockImplementation(() => {});
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ code: 'access_token=private-token\nforged-log',
      requestId: 'private-auth-code', message: 'private-provider-body' }, false, 400));
    await expect(service.getAuthCodeUnionId('private-input-code', 'oauth')).rejects.toThrow('钉钉 OAuth 授权码换用户 token 失败');
    const recorded = JSON.stringify(warning.mock.calls);
    expect(recorded).toContain('stage=token');
    expect(recorded).toContain('status=400');
    expect(recorded).toContain('code=unavailable');
    expect(recorded).not.toMatch(/private-|forged-log|access_token/);
  });

  it('getAuthCodeUnionId 应拒绝不属于系统企业的 OAuth 组织', async () => {
    fetchMock.mockResolvedValueOnce(
      mockJsonResponse({
        accessToken: 'user-access-token',
        refreshToken: 'refresh-token',
        expireIn: 7200,
        corpId: 'other-corp',
      }),
    );

    await expect(service.getAuthCodeUnionId('oauth-code', 'oauth')).rejects.toThrow(
      '当前选择的钉钉组织不属于本系统企业',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('getAuthCodeUnionId 应直接使用企业内部应用免登接口处理客户端授权码', async () => {
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ errcode: 0, access_token: 'corp-token', expires_in: 7200 }))
      .mockResolvedValueOnce(
        mockJsonResponse({
          errcode: 0,
          result: { unionid: 'union-from-app', userid: 'manager001' },
        }),
      );

    const unionId = await service.getAuthCodeUnionId('dd-runtime-code', 'internal');

    expect(unionId).toBe('union-from-app');
    expect(fetchMock.mock.calls[1][0]).toContain('topapi/v2/user/getuserinfo');
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('sns/getuserinfo_bycode'))).toBe(false);
  });
});
