import { Body, Controller, Get, HttpCode, Post, Req, UsePipes } from '@nestjs/common';
import type { Request } from 'express';
import { IsInt, IsOptional, IsString, MinLength } from 'class-validator';
import { AuthService } from './auth.service';
import { PASSWORD_MIN_LENGTH } from '../../common/password-policy';
import { CurrentUser, OpLog, Public, SessionUser } from '../../common/decorators';

export class LoginDto {
  @IsString()
  username!: string;
  @IsString()
  @MinLength(1)
  password!: string;
}

export class RefreshDto {
  @IsString()
  refreshToken!: string;
}

export class LogoutDto {
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class SwitchTenantDto {
  @IsInt()
  tenantId!: number;
}

export class ChangePasswordDto {
  @IsString()
  @MinLength(1)
  oldPassword!: string;
  @IsString()
  @MinLength(PASSWORD_MIN_LENGTH)
  newPassword!: string;

}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @HttpCode(200)
  @Post('login')
  async login(@Req() req: Request, @Body() dto: LoginDto) {
    // A29:限流计数键组合 IP + 用户名,防止同 IP 换用户名绕过
    return this.auth.login(dto.username.trim(), dto.password, clientIp(req));
  }

  @Public()
  @HttpCode(200)
  @Post('refresh')
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refreshToken);
  }

  @HttpCode(200)
  @Post('switch-tenant')
  @OpLog('切换账套')
  switchTenant(@CurrentUser() user: SessionUser, @Body() dto: SwitchTenantDto) {
    return this.auth.switchTenant(user.uid, dto.tenantId);
  }

  @Get('profile')
  profile(@CurrentUser() user: SessionUser) {
    return user;
  }

  @HttpCode(200)
  @Post('password')
  @OpLog('修改本人密码')
  changePassword(@CurrentUser() user: SessionUser, @Body() dto: ChangePasswordDto) {
    return this.auth.changePassword(user.uid, dto.oldPassword, dto.newPassword);
  }

  @HttpCode(200)
  @Post('logout')
  @OpLog('退出登录')
  logout(
    @CurrentUser() user: SessionUser,
    @Req() req: Request,
    @Body() dto: LogoutDto,
  ) {
    return this.auth.logout(user.uid, bearerToken(req), dto.refreshToken);
  }
}

/** 取请求头中的 Bearer access token(只由服务端校验,jti/exp 不接受客户端自报) */
function bearerToken(req: Request): string {
  const authorization = req.headers.authorization || '';
  return authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
}

/** A29:取客户端真实 IP(反代场景优先 x-forwarded-for 首段) */
function clientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}
