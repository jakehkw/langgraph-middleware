import type { END, NodeSpec, START, StateGraph, StateGraphAddNodeOptions } from '@langchain/langgraph';
import type { TraceableFunction } from 'langsmith/traceable';

/**
 * Extract all states from StateGraph
 */
export type StateOf<T> = T extends StateGraph<
  any, infer S, any, any, any, any, any, any, any, any
>
  ? S
  : never;

/**
 * Extract all node names from StateGraph (exclude START / END)
 */
export type NodeNamesOf<T> = T extends StateGraph<
  any, any, any, infer N, any, any, any, any, any, any
>
  ? Exclude<N, typeof START | typeof END>
  : never;

/**
 * Unwrap traceable-wrapped functions to their inner type.
 * Extensible for other wrapper types as needed.
 */
type ExtractFrom<T> = 
  T extends TraceableFunction<infer A> 
    ? A 
    : T;

type IsStateGraph<T> = 
  T extends Promise<StateGraph<any, any, any, any>> | StateGraph<any, any, any, any>
    ? true 
    : false;

export type ExtractStateGraphModule<T> = 
  T extends IsStateGraph<T> ? (p: T) => T
    : T extends (...args: any) => infer R ? IsStateGraph<R> extends true ? T 
    : never
  : never;

export type StateCallback<T> = (p: T) => Partial<T>;

export type MiddleHookFunc<T, U> = 
  ExtractFrom<T> extends StateCallback<U>
    ? T
    : T extends (...args: any) => infer R
      ? MiddleHookFunc<R, U>
      : never;

export type MiddleHook<T, U> = MiddleHookFunc<T, U> | {
  func: MiddleHookFunc<T, U>,
  options?: StateGraphAddNodeOptions,
}

export type LastFunction<T> = 
  T extends (...args: any) => infer R 
    ? R extends Promise<infer P> 
      ? P extends (...args: any) => any 
        ? LastFunction<P>
        : ExtractFrom<T>
      : R extends AsyncIterable<infer Item> 
        ? LastFunction<Item>
        : R extends (...args: any) => any 
          ? LastFunction<R>
          : ExtractFrom<T>
    : never;

export type AnyNodeSpec = NodeSpec<any, any> & StateGraphAddNodeOptions;