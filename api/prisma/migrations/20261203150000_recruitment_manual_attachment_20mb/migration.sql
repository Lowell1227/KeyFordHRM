ALTER TABLE recruitment_intake_files DROP CONSTRAINT recruitment_intake_private_file;
ALTER TABLE recruitment_intake_files ADD CONSTRAINT recruitment_intake_private_file
 CHECK (object_key LIKE 'recruitment-intake/%' AND file_size>0 AND file_size<=20971520);
