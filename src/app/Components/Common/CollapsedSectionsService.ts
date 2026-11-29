import {Injectable, signal} from '@angular/core';
import {AppStorage} from '@src/Model/Storage/AppStorage';

/** Browser-specific view preferences, kept separate from the shared plan library. */
@Injectable({providedIn: 'root'})
export class CollapsedSectionsService
{

	private readonly stateSignal = signal<ReadonlyMap<string, boolean>>(new Map());

	public constructor(private readonly storage: AppStorage)
	{
		try {
			const entries: unknown = JSON.parse(storage.getItem('sftools.folderView') ?? '[]');
			if (Array.isArray(entries)) this.stateSignal.set(new Map(entries.filter(
				(entry): entry is [string, boolean] => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === 'string' && typeof entry[1] === 'boolean',
			)));
		} catch { /* Invalid or unavailable browser preferences use the defaults. */ }
	}

	public isOpen(key: string, defaultOpen: boolean): boolean
	{
		return this.stateSignal().get(key) ?? defaultOpen;
	}

	public toggle(key: string, defaultOpen: boolean): void
	{
		this.set(key, !this.isOpen(key, defaultOpen));
	}

	public set(key: string, open: boolean): void
	{
		this.setMany([key], open);
	}

	public setMany(keys: readonly string[], open: boolean): void
	{
		if (keys.length === 0) {
			return;
		}
		this.stateSignal.update(state => {
			const next = new Map(state);
			keys.forEach(key => next.set(key, open));
			return next;
		});
		try { this.storage.setItem('sftools.folderView', JSON.stringify([...this.stateSignal()])); }
		catch { /* Folding remains usable when browser storage is unavailable. */ }
	}

}
