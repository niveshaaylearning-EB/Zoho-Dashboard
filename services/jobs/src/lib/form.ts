import type { FormEvent } from "react";

/**
 * onSubmit adapter for client forms.
 *
 * React 19 resets every uncontrolled field after a `<form action={fn}>` call completes — including
 * when our server action returns a validation error — which would wipe what the user typed.
 * Submitting through onSubmit keeps the values; forms that should clear on success call form.reset().
 */
export function formSubmit(fn: (fd: FormData, form: HTMLFormElement) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    fn(new FormData(e.currentTarget), e.currentTarget);
  };
}
