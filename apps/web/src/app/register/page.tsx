import { Suspense } from 'react';
import { AuthForm } from '../../components/auth-form';

// useSearchParams in AuthForm (the ?next= target) needs a Suspense boundary for static prerendering.
export default function RegisterPage() {
  return (
    <Suspense>
      <AuthForm mode="register" />
    </Suspense>
  );
}
