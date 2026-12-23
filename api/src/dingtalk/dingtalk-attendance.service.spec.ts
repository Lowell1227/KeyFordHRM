import { ConfigService } from "@nestjs/config";
import { DingtalkService } from "./dingtalk.service";
import {
  DingtalkAttendanceService,
  DingtalkAttendanceQuery,
} from "./dingtalk-attendance.service";
import { convertDingtalkAttendance } from "../payroll/payroll-dingtalk-attendance";

const employeeId = "00000000-0000-4000-8000-000000000001";
const operatorId = "00000000-0000-4000-8000-000000000002";
const query = (
  patch: Partial<DingtalkAttendanceQuery> = {},
): DingtalkAttendanceQuery => ({
  month: "2026-11",
  from: "2026-11-02",
  to: "2026-11-02",
  organization: { corpId: "fictional-corp", verified: true },
  operator: {
    employeeId: operatorId,
    dingtalkUserId: "fictional-hr",
    corpId: "fictional-corp",
  },
  bindings: [
    { employeeId, dingtalkUserId: "fictional-staff", corpId: "fictional-corp" },
  ],
  workflowInstanceRead: false,
  ...patch,
});
const stamp = (time: string) => Date.parse(`2026-11-02T${time}:00+08:00`);
const punch = (id: number, checkType = "OnDuty") => ({
  id,
  planId: id,
  recordId: id + 100,
  userId: "fictional-staff",
  workDate: stamp("00:00"),
  baseCheckTime: stamp(checkType === "OnDuty" ? "09:00" : "18:00"),
  userCheckTime: stamp(checkType === "OnDuty" ? "09:00" : "18:00"),
  checkType,
  timeResult: "Normal",
  locationResult: "Normal",
  sourceType: "USER",
});
const schedule = () =>
  [1, 2].map((id, index) => ({
    id,
    user_id: "fictional-staff",
    corp_id: "fictional-corp",
    work_date: "2026-11-02 00:00:00",
    check_type: index ? "OffDuty" : "OnDuty",
    class_id: 1,
    is_rest: "N",
    real_plan_time: `2026-11-02 ${index ? "18:00" : "09:00"}:00`,
    gmt_modified: "2026-11-02 08:00:00",
  }));
const approval = () => ({
  procInst_id: "fictional-process",
  biz_type: 3,
  tag_name: "leave",
  sub_type: "annual",
  begin_time: "2026-11-02 09:00:00",
  end_time: "2026-11-02 11:00:00",
  duration: "2",
  duration_unit: "hour",
  gmt_finished: "2026-11-01 12:00:00",
});

describe("DingtalkAttendanceService read-only official contracts", () => {
  let service: DingtalkAttendanceService,
    transport: jest.SpyInstance,
    token: jest.Mock;
  let list: (body: any) => any, schedules: any, detail: any, workflow: any;
  it('keeps one enterprise credential snapshot for the whole multi-request read', async () => {
    let version = 1;
    const values = { DINGTALK_CORP_ID: 'fictional-corp', DINGTALK_APP_KEY: 'app-', DINGTALK_APP_SECRET: 'secret-' };
    const config = { get: (key: string) => key === 'DINGTALK_CORP_ID' ? values[key] : values[key] ? values[key] + version : undefined } as ConfigService;
    token.mockImplementation(async () => { version = 2; return 'fictional-token'; });
    service = new DingtalkAttendanceService({ getAccessToken: token } as unknown as DingtalkService, config);
    await service.readRange(query());
    expect(token.mock.calls.length).toBeGreaterThan(1);
    for (const call of token.mock.calls) expect(call[1]).toMatchObject({ corpId: 'fictional-corp', appKey: 'app-1', appSecret: 'secret-1' });
  });
  beforeEach(() => {
    token = jest.fn(async () => "fictional-token");
    service = new DingtalkAttendanceService(
      { getAccessToken: token } as unknown as DingtalkService,
      new ConfigService({ DINGTALK_CORP_ID: "fictional-corp" }),
    );
    list = () => ({
      errcode: 0,
      recordresult: [punch(1), punch(2, "OffDuty")],
      hasMore: false,
    });
    schedules = { errcode: 0, success: true, result: schedule() };
    detail = {
      errcode: 0,
      success: true,
      result: {
        corpId: "fictional-corp",
        userid: "fictional-staff",
        work_date: "2026-11-02 00:00:00",
        attendance_result_list: [],
        approve_list: [],
        class_setting_info: { rest_time_vo_list: [] },
        check_record_list: [
          { user_address: "PRIVATE", user_longitude: "PRIVATE" },
        ],
      },
    };
    workflow = {
      success: "true",
      result: {
        status: "COMPLETED",
        result: "agree",
        originatorUserId: "fictional-staff",
        bizAction: "NONE",
        title: "PRIVATE",
      },
    };
    transport = jest
      .spyOn(global, "fetch")
      .mockImplementation(async (url: any, init?: any) => {
        const target = new URL(String(url)),
          body = init?.body ? JSON.parse(init.body) : null;
        if (target.pathname === "/attendance/list")
          return new Response(JSON.stringify(list(body)), { status: 200 });
        if (target.pathname === "/topapi/attendance/schedule/listbyday")
          return new Response(JSON.stringify(schedules), { status: 200 });
        if (target.pathname === "/topapi/attendance/getupdatedata")
          return new Response(JSON.stringify(detail), { status: 200 });
        if (target.pathname === "/v1.0/workflow/processInstances")
          return new Response(JSON.stringify(workflow), { status: 200 });
        throw new Error("Unexpected external route");
      });
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it("uses the bound operator, not the target, and projects away private detail fields", async () => {
    const result = await service.readRange(query());
    expect(result.complete).toBe(true);
    expect(result.days).toHaveLength(1);
    expect(result.pending).toEqual([]);
    const call = transport.mock.calls.find(([url]) =>
      String(url).includes("/schedule/listbyday"),
    )!;
    expect(JSON.parse(call[1]!.body as string)).toEqual({
      op_user_id: "fictional-hr",
      user_id: "fictional-staff",
      date_time: stamp("00:00"),
    });
    expect(
      transport.mock.calls.every(
        ([, init]) =>
          init?.redirect === "error" && init.signal instanceof AbortSignal,
      ),
    ).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(
      /PRIVATE|fictional-token|fictional-staff|fictional-corp/,
    );
  });
  it.each([
    { organization: { corpId: "other", verified: true } },
    { organization: { corpId: "fictional-corp", verified: false } },
    {
      operator: {
        employeeId: operatorId,
        dingtalkUserId: "",
        corpId: "fictional-corp",
      },
    },
    { from: "2026-11-31" },
    { to: "2026-12-01" },
    { bindings: [] },
    { bindings: [query().bindings[0], query().bindings[0]] },
  ])(
    "rejects untrusted or ambiguous scope before any request: %j",
    async (patch) => {
      await expect(service.readRange(query(patch as any))).rejects.toThrow();
      expect(transport).not.toHaveBeenCalled();
      expect(token).not.toHaveBeenCalled();
    },
  );
  it("splits the inclusive range into seven-day windows and follows offset plus limit", async () => {
    schedules = { errcode: 0, success: true, result: [] };
    detail = { errcode: 60011, errmsg: "PRIVATE" };
    list = (body) => ({
      errcode: 0,
      recordresult:
        body.offset === 0 && body.workDateFrom.startsWith("2026-11-01")
          ? Array.from({ length: 50 }, (_, i) => ({
              ...punch(i + 1),
              workDate: Date.parse("2026-11-01T00:00:00+08:00"),
            }))
          : [],
      hasMore: body.offset === 0 && body.workDateFrom.startsWith("2026-11-01"),
    });
    const result = await service.readRange(
      query({ from: "2026-11-01", to: "2026-11-09" }),
    );
    const calls = transport.mock.calls
      .filter(([url]) => String(url).includes("/attendance/list?"))
      .map(([, init]) => JSON.parse(init!.body as string));
    expect(
      calls.map((b) => [b.workDateFrom, b.workDateTo, b.offset, b.limit]),
    ).toEqual([
      ["2026-11-01 00:00:00", "2026-11-07 00:00:00", 0, 50],
      ["2026-11-01 00:00:00", "2026-11-07 00:00:00", 50, 50],
      ["2026-11-08 00:00:00", "2026-11-09 00:00:00", 0, 50],
    ]);
    expect(result.complete).toBe(false);
    expect(result.pending.some((p) => p.upstreamCode === "60011")).toBe(true);
  });
  it.each([
    "duplicate",
    "empty_more",
    "foreign_person",
    "foreign_day",
    "missing_has_more",
    "oversized",
  ])("fails closed on %s punch pagination", async (kind) => {
    list = (body) => ({
      errcode: 0,
      recordresult:
        kind === "empty_more"
          ? []
          : kind === "oversized"
            ? Array.from({ length: 51 }, (_, i) => punch(i + 1))
            : [
                {
                  ...punch(1),
                  ...(kind === "foreign_person" ? { userId: "foreign" } : {}),
                  ...(kind === "foreign_day"
                    ? { workDate: Date.parse("2026-11-03T00:00:00+08:00") }
                    : {}),
                },
              ],
      ...(kind === "missing_has_more"
        ? {}
        : { hasMore: kind === "duplicate" || kind === "empty_more" }),
    });
    const result = await service.readRange(query());
    expect(result.complete).toBe(false);
    expect(result.pending.length).toBeGreaterThan(0);
    expect(
      transport.mock.calls.filter(([url]) =>
        String(url).includes("/attendance/list?"),
      ).length,
    ).toBeLessThanOrEqual(2);
  });
  it("does not treat an existing approval or its finish time as permission or terminal approval", async () => {
    detail.result.approve_list = [approval()];
    const result = await service.readRange(query());
    expect(result.complete).toBe(false);
    expect(result.pending.map((p) => p.code)).toContain(
      "WORKFLOW_PERMISSION_UNCONFIRMED",
    );
    expect(result.days[0].approvals[0].state).toBe("pending");
    expect(
      transport.mock.calls.some(([url]) => String(url).includes("/workflow/")),
    ).toBe(false);
  });
  it.each([
    ["COMPLETED", "agree", "NONE", "approved"],
    ["RUNNING", "agree", "NONE", "pending"],
    ["COMPLETED", "refuse", "NONE", "pending"],
    ["TERMINATED", "agree", "NONE", "cancelled"],
    ["COMPLETED", "agree", "REVOKE", "pending"],
    ["COMPLETED", "agree", "MODIFY", "pending"],
  ])(
    "checks terminal workflow state %s/%s/%s",
    async (status, result, bizAction, state) => {
      detail.result.approve_list = [approval()];
      workflow.result = { ...workflow.result, status, result, bizAction };
      const read = await service.readRange(
        query({ workflowInstanceRead: true }),
      );
      expect(read.days[0].approvals[0].state).toBe(state);
      const call = transport.mock.calls.find(([url]) =>
        String(url).includes("/workflow/"),
      )!;
      expect(call[1]!.method).toBe("GET");
      expect(call[1]!.headers).toMatchObject({
        "x-acs-dingtalk-access-token": "fictional-token",
      });
      expect(
        new URL(String(call[0])).searchParams.get("processInstanceId"),
      ).toBe("fictional-process");
    },
  );
  it("proves a terminal cancellation without making an otherwise complete normal day pending", async () => {
    detail.result.approve_list = [approval()];
    workflow.result.status = "TERMINATED";
    const result = await service.readRange(
      query({ workflowInstanceRead: true }),
    );
    expect(result.complete).toBe(true);
    expect(result.pending).toEqual([]);
    expect(result.days[0].approvals[0]).toMatchObject({
      state: "cancelled",
      terminalProof: {
        status: "TERMINATED",
        fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      },
    });
    const converted = convertDingtalkAttendance(result, {
      expected: [
        { employeeId, workDate: "2026-11-02", required: true, units: "1" },
      ],
      observationVersion: 1,
      previous: [],
      approvalMappings: { "3:leave:annual": { type: "paid_leave" } },
    });
    expect(converted.complete).toBe(true);
    expect(
      converted.input.records.some((row) => row.state === "cancelled"),
    ).toBe(true);
    expect(
      JSON.stringify(converted.sourceState.map((row) => row.proof)),
    ).not.toMatch(/fictional-staff|fictional-process|PRIVATE/);
  });
  it("keeps workflow permission failure pending without leaking upstream messages", async () => {
    detail.result.approve_list = [approval()];
    transport.mockImplementationOnce(
      async () => new Response(JSON.stringify(list({})), { status: 200 }),
    );
    const fallback = transport.getMockImplementation()!;
    transport.mockImplementation(async (url: any, init?: any) =>
      String(url).includes("/workflow/")
        ? new Response(
            JSON.stringify({
              code: "Forbidden.AccessDenied.AccessTokenPermissionDenied",
              message: "PRIVATE fictional-token",
            }),
            { status: 403 },
          )
        : fallback(url, init),
    );
    const read = await service.readRange(query({ workflowInstanceRead: true }));
    expect(read.complete).toBe(false);
    expect(read.pending.some((p) => p.httpStatus === 403)).toBe(true);
    expect(JSON.stringify(read)).not.toMatch(/PRIVATE|fictional-token/);
  });
  it("rejects organization/person mismatches in the daily response", async () => {
    detail.result.corpId = "foreign";
    const read = await service.readRange(query());
    expect(read.complete).toBe(false);
    expect(read.pending.map((p) => p.code)).toContain(
      "RESPONSE_SCOPE_MISMATCH",
    );
  });
  it("never treats check_date_time as a plan when no matching authoritative card is available", async () => {
    list = () => ({ errcode: 0, recordresult: [], hasMore: false });
    for (const row of schedules.result) {
      delete row.real_plan_time;
      row.check_date_time = "2026-11-02 10:17:00";
    }
    const result = await service.readRange(query());
    expect(result.complete).toBe(false);
    expect(result.pending.map((p) => p.code)).toContain(
      "SCHEDULE_PLAN_UNPROVEN",
    );
    expect(result.days[0].schedule.every((row) => row.plannedAt === null)).toBe(
      true,
    );
  });
  describe("三处应打卡时间的核对", () => {
    const read = () => service.readRange(query({ workflowInstanceRead: true }));
    const convert = (result: Awaited<ReturnType<typeof read>>, required = true) => convertDingtalkAttendance(result, {
      observationVersion: 1, previous: [],
      expected: [{ employeeId, workDate: query().from, required, units: required ? "1" : "0" }],
      approvalMappings: {
        "3:leave:annual": { type: "paid_leave" }, "4:makeup:card": { type: "makeup" },
        "1:extra:rest": { type: "overtime", overtimeKind: "restday" },
      },
    });
    function arrange() {
      const records = [punch(1), punch(2, "OffDuty")];
      const daily = records.map((p): any => ({
        plan_id: p.planId, record_id: p.recordId, check_type: p.checkType, source_type: p.sourceType,
        plan_check_time: p.baseCheckTime, user_check_time: p.userCheckTime,
      }));
      for (const s of schedules.result) s.check_date_time = s.real_plan_time;
      detail.result.attendance_result_list = daily;
      list = () => ({ errcode: 0, hasMore: false, recordresult: records });
      return { records, daily };
    }
    it("keeps both plan directions for flex leave without inventing an attendance interval", async () => {
      const { records, daily } = arrange();
      const [on, off] = schedules.result;
      Object.assign(on, { real_plan_time: stamp("09:30"), features: '{"flexMinutes":[0,30]}' });
      Object.assign(off, { real_plan_time: stamp("18:30"), features: {
        timeAdjustBy: "flex_work", flexChangedSource: "normal_leave", rootPointTime: stamp("18:00"),
        changedCheckTime: stamp("18:30"), checkOriginFlexMinutes: [0, 30], private: "PRIVATE",
      } });
      Object.assign(records[0], { sourceType: "SYSTEM", timeResult: "NotSigned", procInstId: approval().procInst_id });
      daily[0].procInst_id = approval().procInst_id;
      records[1].baseCheckTime = stamp("18:30");
      records[1].userCheckTime = stamp("18:31");
      detail.result.approve_list = [approval()];
      const result = await read();
      expect(result.pending).toMatchObject([
        { code: "FLEX_PLAN_REVIEW", plan: { checkType: "OnDuty", schedule: "09:30:00", daily: "09:00:00" } },
        { code: "FLEX_LEAVE_ADJUSTED", plan: { checkType: "OffDuty", original: "18:00:00",
          schedule: "18:30:00", daily: "18:00:00", punch: "18:30:00" } },
      ]);
      expect(JSON.stringify(result.pending)).not.toMatch(/18:31|PRIVATE|fictional-process/);
      expect(convert(result)).toMatchObject({ complete: false, missingPunches: [], input: { records: [] } });
      off.features.changedCheckTime = stamp("18:31");
      expect((await read()).pending[1].code).toBe("FLEX_PLAN_REVIEW");
      off.features = "{bad json";
      expect((await read()).pending[1].code).toBe("SCHEDULE_PLAN_CONFLICT");
    });
    it("never joins an approved makeup by record time alone", async () => {
      const { records, daily } = arrange();
      Object.assign(records[0], { sourceType: "APPROVE", baseCheckTime: stamp("09:30") });
      daily[0].source_type = "APPROVE";
      detail.result.approve_list = [{ ...approval(), biz_type: 4, tag_name: "makeup", sub_type: "card",
        end_time: approval().begin_time }];
      const result = await read();
      expect(result.pending).toContainEqual(expect.objectContaining({ code: "MAKEUP_LINK_UNPROVEN",
        plan: expect.objectContaining({ checkType: "OnDuty", punch: "09:30:00", daily: "09:00:00" }) }));
      expect(result.days[0].punches[0].processInstanceId).toBeUndefined();
      expect(convert(result)).toMatchObject({ complete: false, makeups: [], input: { records: [] } });
      daily[0].record_id++;
      expect((await read()).pending.map(r => r.code).sort()).toEqual(["APPROVAL_LINK_UNPROVEN", "SCHEDULE_PLAN_CONFLICT"]);
      daily[0].record_id--;
      records[0].baseCheckTime = records[0].userCheckTime;
      const sameTime = await read();
      expect(sameTime.pending.map(r => r.code)).toEqual(["MAKEUP_LINK_UNPROVEN"]);
      expect(sameTime.complete).toBe(false);
      expect(convert(sameTime).input.records).toEqual([]);
      records[1].sourceType = "APPROVE";
      expect((await read()).pending.map(r => r.code).sort()).toEqual(["APPROVAL_LINK_UNPROVEN", "MAKEUP_LINK_UNPROVEN"]);
    });
    it("recognizes only the one-sided minute precision on a mixed rest day without rounding or paying it", async () => {
      const { records, daily } = arrange();
      schedules.result.push({ ...schedules.result[0], id: 3, is_rest: "Y" });
      records.forEach((p, i) => {
        const time = p.baseCheckTime + (i === 0 ? 15000 : 9000);
        Object.assign(schedules.result[i], { check_date_time: time, real_plan_time: time, class_id: null });
        Object.assign(daily[i], { plan_check_time: time, user_check_time: time });
        p.userCheckTime = time;
      });
      detail.result.approve_list = [{ ...approval(), biz_type: 1, tag_name: "extra", sub_type: "rest",
        begin_time: stamp("09:05"), end_time: stamp("18:00") }];
      const result = await read();
      expect(result.pending).toMatchObject([
        { code: "REST_OVERTIME_REVIEW", plan: { schedule: "09:00:15", punch: "09:00:00", daily: "09:00:15" } },
        { code: "REST_OVERTIME_REVIEW", plan: { schedule: "18:00:09", punch: "18:00:00", daily: "18:00:09" } },
      ]);
      expect(convert(result, false)).toMatchObject({ complete: false, coverageComplete: false, input: { records: [] } });
      for (const delta of [1000, 60000, 86400000]) {
        records[1].baseCheckTime = stamp("18:00") + delta;
        const conflict = await read();
        expect(conflict.pending.every(p => p.code === "SCHEDULE_PLAN_CONFLICT")).toBe(true);
        if (delta === 86400000) expect(conflict.pending[1].plan?.punch).toBe("次日 18:00:00");
      }
    });
    it("requires one approved leave covering both original and flex endpoints on both system cards", async () => {
      const { records, daily } = arrange();
      const leave = { ...approval(), begin_time: stamp("00:00"), end_time: stamp("18:30"), duration_unit: "day" };
      detail.result.approve_list = [leave];
      Object.assign(schedules.result[1], { real_plan_time: stamp("18:30"), features: { flexMinutes: [0, 30] } });
      records.forEach((p, i) => {
        Object.assign(p, { timeResult: "NotSigned", sourceType: "SYSTEM", userCheckTime: null, procInstId: leave.procInst_id });
        daily[i].procInst_id = leave.procInst_id;
      });
      const result = await read();
      expect(result.pending.map(p => p.code)).toEqual(["FLEX_LEAVE_COVERED"]);
      expect(convert(result)).toMatchObject({ complete: false, missingPunches: [], input: { records: [] } });
      leave.end_time -= 1000;
      expect((await read()).pending[0].code).toBe("FLEX_PLAN_REVIEW");
      leave.end_time += 1000;
      daily.push({ ...daily[1] });
      expect((await read()).pending[0].code).toBe("SCHEDULE_PLAN_CONFLICT");
      daily.pop();
      workflow.result.status = "RUNNING";
      expect((await read()).pending.some(p => p.code === "FLEX_LEAVE_COVERED")).toBe(false);
    });
    it("preserves conflicts if the subsequent read fails, and accepts identical instants in different zones", async () => {
      const { daily } = arrange();
      daily[0].plan_check_time = "2026-11-02T01:00:00Z";
      expect((await read()).complete).toBe(true);
      daily[0].plan_check_time = "2026-11-02T01:00:00.001Z";
      expect((await read()).pending[0].plan?.daily).toBe("09:00:00.001");
      daily[0].plan_check_time = "2026-11-02T01:01:00Z";
      detail.result.class_setting_info.rest_time_vo_list = [{}];
      const result = await read();
      expect(result.pending.map(r => r.code)).toEqual(["REST_INTERVAL_UNPROVEN", "SCHEDULE_PLAN_CONFLICT"]);
      expect(result.days[0].schedule[0].plannedAt).toBeNull();
    });
  });
  it("uses matching planId and card baseCheckTime, not the employee check time, when real_plan_time is absent", async () => {
    for (const row of schedules.result) {
      delete row.real_plan_time;
      row.check_date_time = "2026-11-02 10:17:00";
    }
    const result = await service.readRange(query());
    expect(result.complete).toBe(true);
    expect(result.days[0].schedule.map((row) => row.plannedAt)).toEqual([
      "2026-11-02T01:00:00.000Z",
      "2026-11-02T10:00:00.000Z",
    ]);
  });
  it("uses daily plan_check_time only for the same planId and card, and rejects conflicting planned times", async () => {
    list = () => ({ errcode: 0, recordresult: [], hasMore: false });
    delete schedules.result[0].real_plan_time;
    detail.result.attendance_result_list = [
      {
        plan_id: 1,
        check_type: "OnDuty",
        plan_check_time: "2026-11-02 09:00:00",
      },
    ];
    expect(
      (await service.readRange(query())).days[0].schedule[0].plannedAt,
    ).toBe("2026-11-02T01:00:00.000Z");
    schedules.result[0].real_plan_time = "2026-11-02 09:30:00";
    const conflict = await service.readRange(query());
    expect(conflict.complete).toBe(false);
    expect(conflict.pending.map((p) => p.code)).toContain(
      "SCHEDULE_PLAN_CONFLICT",
    );
  });
  it("accepts a numeric approval link only when planId, scheduleId and the same daily workflow reference all agree", async () => {
    list = () => ({
      errcode: 0,
      recordresult: [
        {
          ...punch(1),
          approveId: 7,
          procInstId: "fictional-process",
          sourceType: "APPROVE",
        },
        punch(2, "OffDuty"),
      ],
      hasMore: false,
    });
    schedules.result[0].approve_id = 7;
    detail.result.approve_list = [approval()];
    detail.result.attendance_result_list = [
      {
        plan_id: 1,
        check_type: "OnDuty",
        plan_check_time: "2026-11-02 09:00:00",
        procInst_id: "fictional-process",
      },
    ];
    const confirmed = await service.readRange(
      query({ workflowInstanceRead: true }),
    );
    expect(confirmed.complete).toBe(true);
    const converted = convertDingtalkAttendance(confirmed, {
      observationVersion: 1,
      previous: [],
      expected: [
        { employeeId, workDate: "2026-11-02", required: true, units: "1" },
      ],
      approvalMappings: { "3:leave:annual": { type: "paid_leave" } },
    });
    expect(converted.complete).toBe(true);
    expect(
      converted.input.records
        .filter((row) => row.type === "paid_leave")
        .map((row) => row.hours),
    ).toEqual(["2"]);
    expect(
      converted.input.records
        .filter((row) => row.type === "normal")
        .reduce((sum, row) => sum + Number(row.hours), 0),
    ).toBe(7);
    schedules.result[0].approve_id = 8;
    const mismatch = await service.readRange(
      query({ workflowInstanceRead: true }),
    );
    expect(mismatch.complete).toBe(false);
    expect(mismatch.pending.map((p) => p.code)).toContain(
      "APPROVAL_LINK_UNPROVEN",
    );
  });
  it.each(["MODIFY", "REVOKE"])(
    "requires the main workflow final state for %s, rather than rejecting or accepting the link flag alone",
    async (bizAction) => {
      detail.result.approve_list = [approval()];
      workflow.result.bizAction = bizAction;
      workflow.result.mainProcessInstanceId = "fictional-main";
      const fallback = transport.getMockImplementation()!;
      transport.mockImplementation(async (url: any, init?: any) =>
        new URL(String(url)).searchParams.get("processInstanceId") ===
        "fictional-main"
          ? new Response(
              JSON.stringify({
                success: true,
                result: {
                  status: "COMPLETED",
                  result: "agree",
                  originatorUserId: "fictional-staff",
                  bizAction: "NONE",
                },
              }),
              { status: 200 },
            )
          : fallback(url, init),
      );
      const result = await service.readRange(
        query({ workflowInstanceRead: true }),
      );
      expect(result.days[0].approvals[0].state).toBe("approved");
      expect(result.complete).toBe(true);
    },
  );
  it("does not use a completed child when its main workflow is running or cyclic", async () => {
    detail.result.approve_list = [approval()];
    workflow.result.bizAction = "MODIFY";
    workflow.result.mainProcessInstanceId = "fictional-main";
    const fallback = transport.getMockImplementation()!;
    transport.mockImplementation(async (url: any, init?: any) =>
      new URL(String(url)).searchParams.get("processInstanceId") ===
      "fictional-main"
        ? new Response(
            JSON.stringify({
              success: true,
              result: {
                status: "RUNNING",
                result: "agree",
                originatorUserId: "fictional-staff",
              },
            }),
            { status: 200 },
          )
        : fallback(url, init),
    );
    const result = await service.readRange(
      query({ workflowInstanceRead: true }),
    );
    expect(result.complete).toBe(false);
    expect(result.days[0].approvals[0].state).toBe("pending");
  });
  it("cuts off cyclic main-workflow links without refetching the same instance", async () => {
    detail.result.approve_list = [approval()];
    workflow.result.bizAction = "MODIFY";
    workflow.result.mainProcessInstanceId = "fictional-main";
    const fallback = transport.getMockImplementation()!;
    transport.mockImplementation(async (url: any, init?: any) =>
      new URL(String(url)).searchParams.get("processInstanceId") ===
      "fictional-main"
        ? new Response(
            JSON.stringify({
              success: true,
              result: {
                status: "COMPLETED",
                result: "agree",
                originatorUserId: "fictional-staff",
                bizAction: "MODIFY",
                mainProcessInstanceId: "fictional-process",
              },
            }),
            { status: 200 },
          )
        : fallback(url, init),
    );
    const result = await service.readRange(
      query({ workflowInstanceRead: true }),
    );
    expect(result.pending.map((p) => p.code)).toContain(
      "APPROVAL_CHAIN_UNPROVEN",
    );
    expect(result.complete).toBe(false);
    expect(
      transport.mock.calls.filter(([url]) =>
        String(url).includes("/workflow/"),
      ),
    ).toHaveLength(2);
  });
  it("splits more than 50 explicit bound people without discovering or substituting any personnel", async () => {
    const bindings = Array.from({ length: 51 }, (_, i) => ({
      employeeId: `00000000-0000-4000-8000-${String(i + 10).padStart(12, "0")}`,
      dingtalkUserId: `fictional-${i}`,
      corpId: "fictional-corp",
    }));
    transport.mockImplementation(async (url: any, init?: any) => {
      const path = new URL(String(url)).pathname,
        body = JSON.parse(init.body);
      if (path === "/attendance/list")
        return new Response(
          JSON.stringify({ errcode: 0, recordresult: [], hasMore: false }),
        );
      if (path.endsWith("/listbyday"))
        return new Response(
          JSON.stringify({
            errcode: 0,
            success: true,
            result: schedule().map((row) => ({
              ...row,
              user_id: body.user_id,
            })),
          }),
        );
      if (path.endsWith("/getupdatedata"))
        return new Response(
          JSON.stringify({
            ...detail,
            result: { ...detail.result, userid: body.userid },
          }),
        );
      throw new Error("Forbidden discovery route");
    });
    const result = await service.readRange(query({ bindings }));
    expect(result.days).toHaveLength(51);
    const requests = transport.mock.calls
      .filter(([url]) => String(url).includes("/attendance/list?"))
      .map(([, init]) => JSON.parse(init!.body as string));
    expect(requests.map((body) => body.userIdList.length)).toEqual([50, 1]);
    expect(requests.flatMap((body) => body.userIdList)).toEqual(
      bindings.map((row) => row.dingtalkUserId),
    );
  });
  it("rejects a truthy non-boolean organization confirmation before using the token", async () => {
    await expect(
      service.readRange(
        query({
          organization: { corpId: "fictional-corp", verified: "yes" } as any,
        }),
      ),
    ).rejects.toThrow();
    expect(token).not.toHaveBeenCalled();
  });
  it("does not call empty schedule and punch results complete coverage or a rest day", async () => {
    list = () => ({ errcode: 0, recordresult: [], hasMore: false });
    schedules.result = [];
    const result = await service.readRange(query());
    expect(result.complete).toBe(false);
    expect(result.pending.map((p) => p.code)).toContain("SCHEDULE_NOT_PROVEN");
  });
  it("applies the shared deadline to a stalled token without exposing its error", async () => {
    jest.useFakeTimers();
    token.mockImplementation(() => new Promise(() => undefined));
    const pending = service.readRange(query());
    await jest.advanceTimersByTimeAsync(10001);
    // Every failed range is returned as incomplete; no real request is retried.
    await jest.runAllTimersAsync();
    const read = await pending;
    expect(read.complete).toBe(false);
    expect(transport).not.toHaveBeenCalled();
  });
});
