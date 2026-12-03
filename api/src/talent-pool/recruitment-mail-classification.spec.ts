import { classifyRecruitmentMail } from './recruitment-mail-classification';

describe('recruitment inbox classification', () => {
  it.each([
    ['应聘 设计师', ['张某-简历.pdf']], ['Application for designer', ['CV.pdf']],
    ['资料', ['求职简历.docx']], ['转发：电子发票及候选人简历', ['简历.pdf']],
  ])('recognizes explicit resume evidence without trusting a channel: %s', (subject, attachmentNames) => {
    expect(classifyRecruitmentMail({subject, attachmentNames}).classification).toBe('resume');
  });
  it.each(['【中国石化】推送的电子发票', '您的登录验证码', '限时优惠广告', '杭州录用通知书回复'])('keeps clear unrelated mail out of resume work: %s', subject => {
    expect(classifyRecruitmentMail({subject, attachmentNames:['document.pdf']}).classification).toBe('other');
  });
  it.each(['BOSS直聘消息提醒', '资料请查收', '', '新渠道投递通知'])('does not discard unfamiliar or link-only mail: %s', subject => {
    expect(classifyRecruitmentMail({subject, attachmentNames:[]}).classification).toBe('uncertain');
  });
  it('recognizes body-only resumes and prioritizes resume facts over an invoice word', () => {
    expect(classifyRecruitmentMail({subject:'资料', bodyText:'姓名：测试候选人\n手机：19900000000\n工作经历：设计工作',attachmentNames:[]}).classification).toBe('resume');
    expect(classifyRecruitmentMail({subject:'电子发票',attachmentNames:['个人简历.pdf']}).classification).toBe('resume');
  });
  it('does not infer a resume from sender name or an arbitrary pdf alone', () => {
    expect(classifyRecruitmentMail({subject:'通知',sender:'BOSS直聘',attachmentNames:['附件.pdf']}).classification).toBe('uncertain');
  });
  it('keeps application link notifications pending confirmation instead of creating resume work',()=>{
    expect(classifyRecruitmentMail({subject:'应聘设计师通知',bodyText:'点击查看候选人 https://example.invalid/resume',attachmentNames:[]}).classification).toBe('uncertain');
  });
});
