import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import GridViewRounded from '@mui/icons-material/GridViewRounded';
import TableRowsRounded from '@mui/icons-material/TableRowsRounded';
import { COLOR } from '../../theme/colors.js';

export type ProjectsView = 'cards' | 'table';

interface IViewToggleProps {
    value: ProjectsView;
    onChange: (next: ProjectsView) => void;
}

export function ViewToggle({ value, onChange }: IViewToggleProps) {
    return (
        <ToggleButtonGroup
            exclusive
            size="small"
            value={value}
            onChange={(_e, next: ProjectsView | null) => {
                if (next) onChange(next);
            }}
            sx={{
                '& .MuiToggleButton-root': {
                    textTransform: 'none',
                    fontWeight: 600,
                    fontSize: 13,
                    color: COLOR.text.primary,
                    borderColor: COLOR.border.base,
                    backgroundColor: COLOR.bg.elevated,
                    px: 1.5,
                    py: 0.75,
                    gap: 0.75,
                    '&:hover': { backgroundColor: COLOR.neutral.bg },
                    '&.Mui-selected': {
                        backgroundColor: COLOR.text.primary,
                        color: COLOR.text.inverse,
                        '&:hover': { backgroundColor: COLOR.text.primary },
                    },
                },
            }}
        >
            <ToggleButton value="cards">
                <GridViewRounded sx={{ fontSize: 16 }} />
                Cards
            </ToggleButton>
            <ToggleButton value="table">
                <TableRowsRounded sx={{ fontSize: 16 }} />
                Table
            </ToggleButton>
        </ToggleButtonGroup>
    );
}
