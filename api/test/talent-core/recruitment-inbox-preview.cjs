'use strict';

// Test bootstrap only. Never imported by the product or enabled through an HTTP flag.
exports.install = async function install(app, apiRoot) {
  const assert=require('node:assert/strict'),path=require('node:path');
  assert.notEqual(process.env.NODE_ENV,'production');
  assert.equal(process.env.DINGTALK_NOTIFICATION_ENABLED,'false');
  assert.equal(process.env.DINGTALK_INTERVIEW_CALENDAR_ENABLED,'false');
  const {PrismaService}=require(path.join(apiRoot,'dist/src/prisma/prisma.service'));
  const db=app.get(PrismaService);
  const [scope]=await db.$queryRawUnsafe('SELECT current_database() AS database, current_user AS actor');
  assert.equal(scope.database,'recruitment_ux_fictional');assert.equal(scope.actor,'recruitment_preview');
  const {RecruitmentMailboxGateway}=require(path.join(apiRoot,'dist/src/talent-pool/recruitment-mail-gateway'));
  const gateway=app.get(RecruitmentMailboxGateway),mailboxKey='fictional-inbox-preview',authorizedFrom='2037-01-01T00:00:00.000Z';
  const base={receivedAt:'2037-01-02T00:00:00Z',sender:'fictional@example.invalid',attachments:[],attachmentNames:[],sourceChannel:null};
  const messages=[
    {...base,id:'fictional-inbox-resume',subject:'虚构简历投递',bodyText:'姓名：虚构收件测试\n手机：19900000071\n工作经历：虚构设计经历',classification:'resume',classificationReason:'主题包含求职投递线索'},
    {...base,id:'fictional-inbox-uncertain',subject:'虚构新渠道资料请查收',bodyText:'姓名：虚构待确认测试\n手机：19900000072',classification:'uncertain',classificationReason:'简历线索不足，请核对是否为投递邮件'},
    {...base,id:'fictional-inbox-other',subject:'虚构电子发票样例',bodyText:'',classification:'other',classificationReason:'主题为票据，可人工纠正'},
  ];
  const choice={id:'recruitment-mail',name:'虚构收件箱演练',enabled:true,configured:true,stateId:'inboxpreview'};
  const page=items=>({mailboxKey,authorizedFrom,messages:items,nextCursor:null,checkpointCursor:'fictional-inbox-complete'});
  gateway.status=()=>({configured:true});gateway.choices=()=>[choice];gateway.stateId=()=>choice.stateId;
  gateway.sourceForKey=key=>key===mailboxKey?{mailboxId:choice.id,mailboxName:choice.name}:{mailboxId:null,mailboxName:null};
  gateway.select=id=>{
    assert.ok(!id||id===choice.id);
    return {...choice,readPage:async()=>page(messages),readMessage:async messageId=>{
      const original=messages.find(row=>row.id===messageId);assert.ok(original);
      return page([{...original,bodyText:original.bodyText||'姓名：虚构纠正测试\n手机：19900000073'}]);
    }};
  };
};
