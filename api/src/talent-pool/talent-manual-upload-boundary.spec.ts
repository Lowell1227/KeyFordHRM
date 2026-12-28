import {Test} from '@nestjs/testing';
import request from 'supertest';
import {TalentResumeController} from './talent-resume.controller';
import {TalentResumeService,validateResumeFile} from './talent-resume.service';
import {TalentResumeTasksController} from './talent-resume-tasks.controller';
import {TalentResumeTasksService} from './talent-resume-tasks.service';
import {RecruitmentIntakesController} from './recruitment-intakes.controller';
import {RecruitmentIntakesService} from './recruitment-intakes.service';
import {TALENT_FILE_BYTES} from './talent-file-limits';
import {resumePdfFixture} from '../../test/support/resume-pdf-fixture';
describe('Manual multipart exact size boundary',()=>{
 it.each([['/talent-resume/parse',200],['/talent-resume/tasks',202],['/recruitment-intakes/00000000-0000-4000-8000-000000000001/files',201]] as const)('accepts exactly20MiB and rejects20MiB+1 at %s',async(route,status)=>{
  const accept=async(file:Express.Multer.File)=>{await validateResumeFile(file);return{size:file.size};};
  const module=await Test.createTestingModule({controllers:[TalentResumeController,TalentResumeTasksController,RecruitmentIntakesController],providers:[{provide:TalentResumeService,useValue:{parse:accept}},{provide:TalentResumeTasksService,useValue:{start:accept}},{provide:RecruitmentIntakesService,useValue:{upload:(_id,_revision,file)=>accept(file)}}]}).compile();
  const app=module.createNestApplication({logger:false});app.use((req,_res,next)=>{req.user={id:'fictional-hr',sysRole:'hr'};next();});await app.init();
  try{for(const extra of [0,1]){const bytes=resumePdfFixture({size:TALENT_FILE_BYTES+extra});const send=request(app.getHttpServer()).post(route);if(route.includes('recruitment-intakes'))send.field('expectedRevision','1');const result=await send.attach('file',bytes,'fictional-boundary.pdf').expect(extra?413:status);if(!extra)expect(result.body.size).toBe(TALENT_FILE_BYTES);}}
  finally{await app.close();}
 });
});
