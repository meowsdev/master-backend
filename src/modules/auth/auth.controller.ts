import {
  UseGuards,
  Body,
  Controller,
  Get,
  Query,
  HttpCode,
  Patch,
  Post,
  Req,
  Res,
  UnauthorizedException,
  UseFilters,
} from '@nestjs/common';
import type * as express from 'express';
import { AuthService } from './auth.service';
import { OtpThrottledFilter } from './otp-throttled.exception';
import { SessionsService } from './sessions.service';
import {
  clearAuthCookies,
  extractAccessToken,
  readCookie,
  REFRESH_COOKIE,
  setAuthCookies,
} from './auth-cookies.util';
import { RequestOtpDto } from './dto/request-otp.dto';
import { VerifyOtpDto } from './dto/verify-otp.dto';
import {
  CompleteProfileDto,
  SwitchProfileDto,
} from './dto/complete-profile.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { TechnicianLoginDto } from './dto/technician-login.dto';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Auth } from './decorators/auth.decorator';
import { RateLimited, RateLimitGuard } from '../../common/rate-limit.guard';

@ApiTags('Auth')
@UseGuards(RateLimitGuard)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly sessions: SessionsService,
  ) {}

  @ApiOperation({
    summary: 'Is this username free? (public, used by the sign-up form)',
  })
  // Public and unauthenticated: without a cap it is a free user-enumeration endpoint.
  @RateLimited(120, 60)
  @Get('username-available')
  checkUsername(@Query('username') username: string) {
    return this.authService.checkUsername(username);
  }

  @ApiOperation({ summary: 'Request Otp Via Phone Number' })
  @UseFilters(OtpThrottledFilter)
  @Post('request-otp')
  requestOtp(@Body() data: RequestOtpDto, @Req() req: express.Request) {
    const ip = req.ip;
    return this.authService.requestOtp(data, ip);
  }

  @ApiOperation({
    summary: 'Verify OTP and start a cookie session',
    description:
      'Sets httpOnly access_token and refresh_token cookies; tokens are not returned in the body.',
  })
  // The OTP service already counts wrong codes per number; this stops a script working through numbers.
  @RateLimited(30, 300)
  @Post('verify-otp')
  async verifyOtp(
    @Body() data: VerifyOtpDto,
    @Req() req: express.Request,
    @Res({ passthrough: true }) res: express.Response,
  ) {
    const { user, tokens } = await this.authService.verifyOtp(data, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
    setAuthCookies(res, tokens);
    return { user };
  }

  @ApiOperation({ summary: 'Technician direct password login' })
  // Password login had no limit at all: 30 attempts per 5 minutes from one caller.
  @RateLimited(30, 300)
  @Post('technician-login')
  technicianLogin(
    @Body() data: TechnicianLoginDto,
    @Req() req: express.Request,
  ) {
    return this.authService.technicianLogin(data, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });
  }

  @ApiOperation({
    summary: 'Rotate the refresh token and issue a new token pair',
    description:
      'Reads the refresh_token cookie (or a legacy body token). Every call returns a new access and refresh token, each valid for a fresh full lifetime.',
  })
  // A real browser refreshes rarely; generous enough that parallel tabs never hit it.
  @RateLimited(60, 300)
  @HttpCode(200)
  @Post('refresh')
  async refresh(
    @Body() data: RefreshTokenDto,
    @Req() req: express.Request,
    @Res({ passthrough: true }) res: express.Response,
  ) {
    const cookieToken = readCookie(req, REFRESH_COOKIE);
    const presentedToken = cookieToken ?? data.refreshToken;
    if (!presentedToken) {
      throw new UnauthorizedException('Session expired, please login again');
    }

    const tokens = await this.sessions.rotate(presentedToken, {
      userAgent: req.headers['user-agent'],
      ipAddress: req.ip,
    });

    if (cookieToken) {
      setAuthCookies(res, tokens);
      return { message: 'Session refreshed' };
    }
    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  @ApiOperation({
    summary: 'Log out of the current session',
    description:
      'The only way a session normally ends. Works with an expired access token and always clears both cookies.',
  })
  @HttpCode(200)
  @Post('logout')
  async logout(
    @Body() data: RefreshTokenDto,
    @Req() req: express.Request,
    @Res({ passthrough: true }) res: express.Response,
  ) {
    await this.sessions.logout(
      readCookie(req, REFRESH_COOKIE) ?? data.refreshToken,
      extractAccessToken(req),
    );
    clearAuthCookies(res);
    return { message: 'Logged Out Successfully' };
  }

  @ApiOperation({ summary: 'Log out of every device' })
  @Auth()
  @HttpCode(200)
  @Post('logout-all')
  async logoutAll(
    @Req() req: { user: { id: string } },
    @Res({ passthrough: true }) res: express.Response,
  ) {
    await this.sessions.revokeAllForUser(req.user.id);
    clearAuthCookies(res);
    return { message: 'Logged out of all sessions' };
  }

  @ApiOperation({ summary: 'Get logged in user with profile IDs' })
  @Auth()
  @Get('me')
  me(@Req() req: { user: { id: string } }) {
    return this.authService.getMe(req.user.id);
  }

  @ApiOperation({
    summary: 'Complete profile and create role profile',
    description:
      'Send email, fullName, and role. A new sign-up may pick CUSTOMER or PROVIDER; staff roles (counselor included) are given by an admin.',
  })
  @Auth()
  @Patch('complete-profile')
  completeProfile(
    @Body() data: CompleteProfileDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.authService.completeProfile(req.user.id, data);
  }

  @ApiOperation({
    summary: 'Switch current active profile',
    description:
      'Use this when one mobile number has multiple profiles. It creates the selected profile if missing and returns activeProfile.',
  })
  @Auth()
  @Post('switch-profile')
  switchProfile(
    @Body() data: SwitchProfileDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.authService.switchProfile(req.user.id, data.role);
  }

  @ApiOperation({ summary: 'Recharge provider wallet balance' })
  @Auth()
  @Post('provider/recharge-wallet')
  rechargeProviderWallet(
    @Req() req: { user: { id: string } },
    @Body('amount') amount: number,
  ) {
    return this.authService.rechargeProviderWallet(req.user.id, Number(amount));
  }
}
