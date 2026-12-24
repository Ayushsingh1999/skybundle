declare module 'react' {
  export type ComponentType<P = Record<string, unknown>> = (props: P) => unknown;
  export function useEffect(effect: () => void | (() => void), deps?: readonly unknown[]): void;
  export function createElement(
    type: unknown,
    props?: Record<string, unknown> | null,
    ...children: unknown[]
  ): unknown;
}
