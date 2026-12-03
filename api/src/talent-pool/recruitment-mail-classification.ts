export type RecruitmentMailClassification = 'resume' | 'uncertain' | 'other';
export interface RecruitmentMailEvidence { subject: string; sender?: string; attachmentNames: string[]; bodyText?: string }

/** Conservative local routing; it never verifies a platform identity or creates a talent. */
export function classifyRecruitmentMail(input: RecruitmentMailEvidence): {classification: RecruitmentMailClassification; classificationReason: string} {
  const names=input.attachmentNames.join(' '), subject=input.subject;
  const resumeFile=/(?:简历|履历|求职|résumé|resume|(?:^|[\s_.-])cv(?:[\s_.-]|$))/i.test(names);
  const resumeSubject=/(?:应聘|求职|候选人简历|简历投递|投递简历|\bresume\b|\bcv\b|application\s+for)/i.test(subject);
  const facts=(input.bodyText??'').match(/(?:姓名|手机|电话|学历|教育经历|工作经历|项目经历|\b(?:name|phone|education|experience)\b)\s*[:：]/gi)??[];
  if(input.bodyText?.trim()&&!input.attachmentNames.length&&facts.length<2&&/(?:点击|查看|链接|\b(?:click|view|link)\b)/i.test(input.bodyText))
    return {classification:'uncertain',classificationReason:'邮件只有查看通知或链接，请核对是否有可用简历'};
  if(resumeFile||resumeSubject||new Set(facts.map(f=>f.toLowerCase())).size>=2)
    return {classification:'resume',classificationReason:resumeFile?'附件名称包含简历线索':resumeSubject?'主题包含求职投递线索':'正文包含多项简历资料，仍需核对'};
  // Do not classify unknown mail as other merely because it lacks a recognized keyword.
  if(/电子发票|发票开具|登录验证码|登陆验证码|安全验证码|限时优惠|促销广告|录用通知书|offer\s+(?:accepted|acceptance)/i.test(subject))
    return {classification:'other',classificationReason:'主题为票据、账号通知或其他业务邮件，可人工纠正'};
  return {classification:'uncertain',classificationReason:'简历线索不足，请核对是否为投递邮件'};
}
