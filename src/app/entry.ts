import { startupAgreementRoute } from '@/shared/contracts/startup-agreement'

if (location.hash === '#' + startupAgreementRoute) void import('./startup-agreement-entry')
else void import('./main')
