import React from 'react';
import {
    Dialog,
    DialogContent,
    DialogTitle,
} from './ui/dialog';
import { Button } from './ui/button';
import { AlertCircle, Trash2 } from 'lucide-react';
import { cn } from '../lib/utils';

const ConfirmModal = ({ 
    isOpen, 
    onClose, 
    onConfirm, 
    title = "Are you sure?", 
    description = "This action cannot be undone.", 
    confirmText = "Delete", 
    cancelText = "Cancel",
    variant = "destructive",
    loading = false,
    confirmDisabled = false
}) => {
    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && !loading && onClose()}>
            <DialogContent className="max-w-lg p-5 bg-white dark:bg-slate-950 border-slate-200 dark:border-slate-800 shadow-2xl rounded-2xl overflow-hidden [&>button]:hidden">
                <div className="flex flex-col sm:flex-row gap-4 items-start">
                    <div className={cn(
                        "w-9 h-9 rounded-full flex items-center justify-center shrink-0 mt-0.5",
                        variant === 'destructive' 
                            ? "bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-50" 
                            : "bg-indigo-50 dark:bg-indigo-500/10 text-indigo-600 dark:text-indigo-50"
                    )}>
                        {variant === 'destructive' ? <Trash2 className="h-5 w-5" /> : <AlertCircle className="h-5 w-5" />}
                    </div>
                    <div className="space-y-1 flex-1">
                        <DialogTitle className="text-xl font-bold text-slate-900 dark:text-white tracking-tight">{title}</DialogTitle>
                        <div className="text-[13.5px] font-medium text-slate-500 dark:text-slate-400 leading-relaxed">
                            {description}
                        </div>
                    </div>
                </div>
                <div className="mt-4 flex flex-col-reverse sm:flex-row gap-2.5 sm:justify-end">
                    <Button 
                        variant="outline" 
                        onClick={onClose} 
                        disabled={loading}
                        className="w-full sm:w-auto h-9 px-5 border-slate-200 dark:border-slate-800 bg-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-900 hover:text-slate-900 dark:hover:text-white rounded-xl transition-all font-semibold text-xs"
                    >
                        {cancelText}
                    </Button>
                    <Button 
                        variant={variant === 'destructive' ? 'destructive' : variant}
                        onClick={onConfirm} 
                        disabled={loading || confirmDisabled}
                        className={cn(
                            "w-full sm:w-auto h-9 px-5 font-bold rounded-xl shadow-lg transition-all active:scale-95 text-xs",
                            variant === 'destructive' 
                                ? "bg-red-600 hover:bg-red-700 text-white border-0 shadow-red-600/20" 
                                : "bg-indigo-600 hover:bg-indigo-700 text-white border-0 shadow-indigo-600/20"
                        )}
                    >
                        {loading ? (
                            <div className="flex items-center gap-2">
                                <div className="h-3 w-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                                <span>Processing...</span>
                            </div>
                        ) : confirmText}
                    </Button>
                </div>
            </DialogContent>
        </Dialog>
    );
};

export default ConfirmModal;
