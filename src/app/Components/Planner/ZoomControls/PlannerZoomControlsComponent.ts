import {Component, ChangeDetectionStrategy} from '@angular/core';
import {FaIconComponent} from '@fortawesome/angular-fontawesome';
import {faArrowRotateLeft, faArrowRotateRight, faExpand, faImage, faLayerGroup, faMinus, faPlus} from '@fortawesome/free-solid-svg-icons';
import {AppTooltipDirective} from '@src/Components/Common/AppTooltipDirective';
import {GraphExportDialogService} from '@src/Components/Planner/Export/GraphExportDialogService';
import {GraphHistoryService} from '@src/Components/Planner/GraphHistoryService';
import {PlannerActionsService} from '@src/Components/Planner/PlannerActionsService';
import {PlannerGraphService} from '@src/Components/Planner/PlannerGraphService';
import {HotkeyService} from '@src/Model/Hotkeys/HotkeyService';
import {SettingsManager} from '@src/Model/Settings/SettingsManager';

@Component({
	selector: 'planner-zoom-controls',
	templateUrl: './PlannerZoomControlsComponent.html',
	imports: [FaIconComponent, AppTooltipDirective],
	changeDetection: ChangeDetectionStrategy.Eager,
	styles: [`
		:host {
			display: flex;
			flex-direction: column;
			background: #1b2834;
			border: 1px solid #34475a;
			overflow: hidden;
		}
		.zb {
			width: 30px;
			height: 28px;
			display: flex;
			align-items: center;
			justify-content: center;
			border: none;
			border-bottom: 1px solid #34475a;
			background: transparent;
			color: #9fb0c0;
			font-size: 15px;
			line-height: 1;
			cursor: pointer;
		}
		.zb:last-child { border-bottom: none; }
		.zb:hover:not(:disabled) { background: rgba(255,255,255,0.08); color: #fff; }
		.zb[aria-pressed='true'] { background: #34475a; color: #f0ad4e; }
		.zb:disabled { color: #4a5d71; cursor: default; }
	`],
})
export class PlannerZoomControlsComponent
{

	public readonly faPlus = faPlus;
	public readonly faMinus = faMinus;
	public readonly faExpand = faExpand;
	public readonly faArrowRotateLeft = faArrowRotateLeft;
	public readonly faArrowRotateRight = faArrowRotateRight;
	public readonly faImage = faImage;
	public readonly faLayerGroup = faLayerGroup;

	public constructor(
		private readonly plannerGraph: PlannerGraphService,
		private readonly actions: PlannerActionsService,
		public readonly history: GraphHistoryService,
		public readonly hotkeys: HotkeyService,
		private readonly exportDialog: GraphExportDialogService,
		private readonly settings: SettingsManager,
	)
	{
	}

	public undo(): void
	{
		this.actions.requestUndo();
	}

	public redo(): void
	{
		this.actions.requestRedo();
	}

	public zoomIn(): void
	{
		this.plannerGraph.zoomIn();
	}

	public zoomOut(): void
	{
		this.plannerGraph.zoomOut();
	}

	public zoomFit(): void
	{
		this.plannerGraph.zoomFit();
	}

	public exportImage(): void
	{
		this.exportDialog.open();
	}

	public get machineGroupingEnabled(): boolean
	{
		return this.settings.graph().machineDisplay === 'output-groups';
	}

	public toggleMachineGrouping(): void
	{
		this.settings.updateGraph({machineDisplay: this.machineGroupingEnabled ? 'stored-groups' : 'output-groups'});
	}

}
