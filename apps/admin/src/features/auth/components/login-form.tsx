// SPDX-License-Identifier: AGPL-3.0-only
import { zodResolver } from '@hookform/resolvers/zod';
import { LoaderCircle } from 'lucide-react';
import { useState } from 'react';
import { useForm } from 'react-hook-form';

import { FormAlert } from '@/components/form-alert';
import { Button } from '@/components/ui/button';
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from '@/components/ui/form';
import { Input } from '@/components/ui/input';
import { errorCode, errorMessage } from '@/lib/error-message';
import { strings } from '@/strings';
import { type LoginRequest, loginRequestSchema } from '@app/shared';

import { useLogin } from '../api';

export function LoginForm({ onSuccess }: { onSuccess: () => void }) {
  const login = useLogin();
  const [mfaRequired, setMfaRequired] = useState(false);
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const form = useForm<LoginRequest>({
    resolver: zodResolver(loginRequestSchema),
    defaultValues: { email: '', password: '' },
  });

  const submit = form.handleSubmit((values) => {
    login.mutate(
      {
        ...values,
        ...(mfaRequired && !useRecoveryCode ? { mfaCode } : {}),
        ...(mfaRequired && useRecoveryCode ? { recoveryCode: mfaCode } : {}),
      },
      {
        onSuccess,
        onError: (error) => {
          if (errorCode(error) === 'mfa_required') setMfaRequired(true);
        },
      },
    );
  });

  return (
    <Form {...form}>
      <form onSubmit={(event) => void submit(event)} className="space-y-5" noValidate>
        <FormAlert
          message={errorMessage(login.error, {
            invalid_credentials: strings.auth.invalidCredentials,
            mfa_required: strings.auth.mfaRequired,
          })}
        />
        <FormField
          control={form.control}
          name="email"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{strings.auth.email}</FormLabel>
              <FormControl>
                <Input type="email" autoComplete="email" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="password"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{strings.auth.password}</FormLabel>
              <FormControl>
                <Input type="password" autoComplete="current-password" {...field} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {mfaRequired ? (
          <div className="space-y-2">
            <label htmlFor="login-mfa-code" className="text-sm font-medium">
              {useRecoveryCode ? strings.auth.recoveryCode : strings.auth.authenticatorCode}
            </label>
            <Input
              id="login-mfa-code"
              autoComplete="one-time-code"
              inputMode={useRecoveryCode ? 'text' : 'numeric'}
              value={mfaCode}
              onChange={(event) => {
                setMfaCode(event.target.value);
              }}
              required
            />
            <button
              type="button"
              className="text-sm underline"
              onClick={() => {
                setUseRecoveryCode((previous) => !previous);
                setMfaCode('');
              }}
            >
              {useRecoveryCode ? strings.auth.useAuthenticator : strings.auth.useRecoveryCode}
            </button>
          </div>
        ) : null}
        <Button
          type="submit"
          className="w-full"
          disabled={login.isPending}
          aria-busy={login.isPending}
        >
          {login.isPending ? (
            <LoaderCircle
              aria-hidden="true"
              className="size-4 animate-spin motion-reduce:animate-none"
            />
          ) : null}
          {strings.auth.logIn}
        </Button>
      </form>
    </Form>
  );
}
