import { Module } from '@nestjs/common';
import { AppController } from './app.controller';
import { AuthController, AuthService } from './auth.controller';
import { DatabaseService } from './database.service';
import { GroupsController } from './groups.controller';
import { InvitationsController } from './invitations.controller';
import { PasskeysController } from './passkeys.controller';

@Module({
  controllers: [AppController, AuthController, GroupsController, InvitationsController, PasskeysController],
  providers: [AuthService, DatabaseService],
})
export class AppModule {}
