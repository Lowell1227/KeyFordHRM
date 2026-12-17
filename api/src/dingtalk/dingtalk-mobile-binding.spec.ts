import { DingtalkService } from './dingtalk.service';
describe('DingTalk exact single member lookup', () => {
  const mobile = '13900000001';
  let service: DingtalkService;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    service = new DingtalkService({ get: (key: string) => ({ DINGTALK_APP_KEY: 'fictional-app', DINGTALK_APP_SECRET: 'fictional-secret', DINGTALK_CORP_ID: 'fictional-corp' })[key] } as any);
    fetchMock = jest.spyOn(global, 'fetch') as any;
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ errcode: 0, access_token: 'fictional-token' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ errcode: 0, result: { userid: 'fictional-id' } }) })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ errcode: 0, result: { userid: 'fictional-id', unionid: 'fictional-union', name: '虚构成员', mobile, active: true } }) });
  });
  afterEach(() => jest.restoreAllMocks());
  it('gets by mobile then verifies the same member detail', async () => {
    expect(await service.findMemberByMobile(mobile)).toMatchObject({ userid: 'fictional-id', mobile });
    expect(fetchMock.mock.calls[1][0]).toContain('/topapi/v2/user/getbymobile');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ mobile });
  });
  it.each([{ userid: 'other-id' }, { mobile: '' }, { mobile: '13900000002' }, { active: false }])('rejects invalid member details %j', async changed => {
    jest.spyOn(service, 'fetchUserDetail').mockResolvedValue({ userid: 'fictional-id', unionid: 'union', name: '虚构成员', mobile, active: true, ...changed } as any);
    await expect(service.findMemberByMobile(mobile)).rejects.toThrow();
  });
  it.each([
    { errcode: 60121 }, { errcode: 60011 }, { errcode: 0, result: [{ userid: 'one' }, { userid: 'two' }] },
    { errcode: 0, result: { userid: '' } },
  ])('fails closed on no member, insufficient platform scope or ambiguous response %j', async response => {
    fetchMock.mockReset().mockResolvedValueOnce({ ok: true, json: async () => ({ errcode: 0, access_token: 'fictional-token' }) })
      .mockResolvedValueOnce({ ok: true, json: async () => response });
    await expect(service.findMemberByMobile(mobile)).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
  it('does not expose upstream errors or mobile in failures', async () => {
    fetchMock.mockReset().mockRejectedValue(new Error(`raw-provider-error-${mobile}`));
    const error = await service.findMemberByMobile(mobile).catch(value => value);
    expect(error.getStatus()).toBe(503);
    expect(error.message).not.toContain(mobile);
    expect(error.message).not.toContain('raw-provider-error');
  });
});
