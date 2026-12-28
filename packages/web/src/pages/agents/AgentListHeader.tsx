import Button from '@mui/material/Button';
import AddRounded from '@mui/icons-material/AddRounded';
import FileUploadRounded from '@mui/icons-material/FileUploadRounded';
import MonitorHeartRounded from '@mui/icons-material/MonitorHeartRounded';
import { Link as RouterLink } from 'react-router-dom';
import { COLOR } from '../../theme/colors.js';
import { PageHeader } from '../../components/PageHeader.js';

interface Props {
    installedCount: number;
    categoryCount: number;
    /** Absent for members: Add Agent is hidden (POST /api/agents is org_admin). */
    onAdd?: () => void;
    onImport?: () => void;
    /** GET /api/agents/performance is org_admin. */
    showPerformance?: boolean;
}

export function AgentListHeader({
    installedCount,
    categoryCount,
    onAdd,
    onImport,
    showPerformance = true,
}: Props) {
    const subtitle =
        installedCount === 0
            ? '0 installed'
            : `${installedCount} installed · ${categoryCount} ${categoryCount === 1 ? 'category' : 'categories'}`;
    return (
        <PageHeader
            icon="smart_toy"
            title="Agents"
            subtitle={<>{subtitle}</>}
            actions={
                <>
                    {showPerformance && (
                        <Button
                            variant="outlined"
                            component={RouterLink}
                            to="/agents/performance"
                            startIcon={<MonitorHeartRounded sx={{ fontSize: 18 }} />}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 600,
                                fontSize: 13.5,
                                px: 1.5,
                                py: 0.625,
                            }}
                        >
                            Fleet performance
                        </Button>
                    )}
                    {onImport && (
                        <Button
                            variant="outlined"
                            startIcon={<FileUploadRounded sx={{ fontSize: 18 }} />}
                            onClick={onImport}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 600,
                                fontSize: 13.5,
                                px: 1.5,
                                py: 0.625,
                                display: { xs: 'none', md: 'inline-flex' },
                            }}
                        >
                            Import zip
                        </Button>
                    )}
                    {onAdd && (
                        <Button
                            variant="contained"
                            startIcon={<AddRounded sx={{ fontSize: 18 }} />}
                            onClick={onAdd}
                            sx={{
                                textTransform: 'none',
                                fontWeight: 600,
                                fontSize: 13.5,
                                px: 1.5,
                                py: 0.625,
                                bgcolor: COLOR.brand.fill,
                                boxShadow: 'none',
                                display: { xs: 'none', md: 'inline-flex' },
                                '&:hover': { bgcolor: COLOR.brand.fillHover, boxShadow: 'none' },
                            }}
                        >
                            Add Agent
                        </Button>
                    )}
                </>
            }
        />
    );
}
