import {NodeColors} from '@src/Model/Settings/NodeColors';
import {MachineDisplayMode} from '@src/Model/Settings/MachineDisplayMode';

/** Graph preferences from earlier versions; only SettingsDefaults.normalize reads them. */
export interface LegacyGraphSettings
{

	readonly nodeColors?: Partial<NodeColors>;

	readonly nodeFillStrength?: number;
	readonly machineDisplay?: MachineDisplayMode | 'total-and-groups';

}
