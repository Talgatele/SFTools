import {Subject} from 'rxjs';

/** Synchronous like localStorage because services read it in their constructors. */
export abstract class AppStorage
{
	/** Remote changes only: consumers reload without writing the snapshot back. */
	public readonly changes = new Subject<readonly string[]>();

	/** Allow a short gesture debounce to finish before replacing its visible model. */
	public deferRemoteUpdates(): void {}

	public abstract getItem(key: string): string | null;

	public abstract setItem(key: string, value: string): void;

	public abstract removeItem(key: string): void;

	public abstract keys(prefix: string): string[];

}
