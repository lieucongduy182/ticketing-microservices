import { Suspense } from 'react';
import { AuthForm } from '../../components/auth-form';

// useSearchParams in AuthForm (the ?next= target) needs a Suspense boundary for static prerendering.
export default function LoginPage() {
  return (
    <Suspense>
      <AuthForm mode="login" />
    </Suspense>
  );
}
