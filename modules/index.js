// ============================================================
// modules/index.js — 管理後台入口，匯入所有模組並綁定 window
// ============================================================

// ===== 匯入模組 =====
import {
    showPage, checkAdminPermission, updateAdminInfo,
    applyRoleVisibility, applyAdminFeatureVisibility,
    switchFieldSalesAdmin,
    renderAdminCompanySwitcher, switchCompanyAdmin
} from './auth.js?v=20261127-empcols159';

import {
    loadAuditLogs, exportReport, initReportMonth
} from './audit.js?v=20261215-leavehours170';

import {
    showAddEmployeeModal, closeAddEmployeeModal, initEmployeeFormHandler,
    showJoinQRCode, closeQRModal, loadEmployeeList, updateEmployeeRoleAdmin, updateEmployeeGpsRelaxed,
    searchEmployees, openSalarySettingModal, closeSalarySettingModal,
    onSalaryTypeChange, saveSalarySetting, openEditEmployeeModal,
    closeEditEmployeeModal, saveEditEmployee, loadDepartmentOptions, addNewDepartment,
    showRegisterQRCode, closeRegisterQrModal, downloadRegisterQR,
    switchEmployeeTab, loadPendingEmployees, approveEmployee, rejectEmployee, loadPendingCount,
    loadUnbindEmployees, quickBindLine,
    showResignModal, closeResignModal, confirmResign, restoreEmployee,
    loadResignedEmployees, loadAllEmployees
} from './employees.js?v=20261127-planb161';

import {
    switchApprovalType, switchLeaveTab, loadLeaveApprovals, approveLeave,
    openAdminProxyLeaveModal, closeAdminProxyLeaveModal, toggleAdminProxyLeaveTimes, submitAdminProxyLeave,
    switchStaffTab, adjustMaxLeave, loadMaxLeaveSetting, saveMaxLeave,
    loadSchedulingMode, selectSchedulingMode, setFixedPreset,
    applySchedulingModeUI, applyShiftTabMode, saveSchedulingMode,
    loadLunchManagers, addLunchManager, removeLunchManager, saveLunchDeadline, loadLunchDeadline,
    saveAttendanceSettings, loadAttendanceSettings,
    loadAdminLunchStats, openAdminLunchTodayModal, closeAdminLunchTodayModal, submitAdminLunchToday,
    loadStaffOverview, changeLeaveCal,
    resetLeaveCal, loadLeaveCal,
    clearLeaveState
} from './leave.js?v=20261215-leavehours170';

import {
    changeShiftWeek, resetShiftWeek, loadShiftMgr, cycleShift,
    saveSchedule, copyLastWeek, switchMakeupTab, loadMakeupApprovals,
    approveMakeupPunch, rejectMakeupPunchPrompt, rejectMakeupPunch, batchApproveTodayGpsMakeups,
    switchOtTab, loadOtApprovals, approveOt, rejectOtPrompt, rejectOt,
    loadSwapApprovals, approveSwap, rejectSwap,
    loadShiftTypeList, showAddShiftTypeForm, editShiftTypeById, deleteShiftTypeById, saveShiftType, deleteShiftType,
    loadEmployeeShiftModes, toggleShiftModeRow, saveAllShiftModes, smMarkChanged, smClearChanged, smHasUnsavedChanges,
    clearSchedulesState
} from './schedules.js?v=20261128-planb162';

import {
    BONUS_MATRIX, loadHybridBonusData, renderSelectedBonusCard,
    updatePerformance, updateAdjustment, toggleMatrixRef,
    saveAllBonuses, exportBonusCSV,
    clearPayrollState,
    loadPayrollConfig, savePayrollConfig,
    initPayrollPage, toggleSalarySettingPanel, loadSalarySettingList,
    onBatchSalaryTypeChange, onBatchSalaryBaseChange, saveAllSalarySettings,
    loadPayrollData, renderPayrollView, updatePayrollAdjustment,
    saveAllPayroll, publishPayroll, exportPayrollExcel, exportPayrollCSV,
    loadInsuranceBrackets, showInsModal, closeInsModal,
    editInsBracket, saveInsBracket, deleteInsBracket, updateAllInsRates,
    switchPayTab,
    initAuditPage, loadAuditData
} from './payroll.js?v=20261216-yearend';

import {
    loadRestaurantList, openRestaurantDetail, previewStoreOrder, openKDS,
    toggleAcceptOrders, switchRestaurantTab, loadStoreOrders,
    showOrderDetail, closeOrderDetail, updateOrderStatus, toggleOrderSound,
    showStoreModal, editStore, closeStoreModal, saveStore, uploadStoreImage, clearStoreImage,
    showStoreQR, closeStoreQR, getStoreOrderUrl, copyStoreUrl,
    openStorePreview, loadMenuCategories, addMenuCategory,
    renameMenuCategory, deleteMenuCategory, editCategoryTime, loadMenuItems, showMenuItemForm,
    editMenuItem, cancelMenuItemForm, toggleMiSection, toggleMiPreview,
    updateOptBadge, toggleComboSwitch, saveMenuItem, deleteMenuItem,
    toggleItemAvail, handleMenuImageUpload,
    OPTION_TEMPLATES, applyOptionTemplate, addOptionGroup,
    removeOptionGroup, addOptionChoice, removeOptionChoice,
    toggleOptionType, toggleOptionReq, addComboGroup, removeComboGroup,
    saveBusinessHours, saveLineGroupId, saveLoyaltyConfig,
    setOrderMode, saveRdLoyaltyEnabled,
    generateTableQRCodes, printTableQRCodes,
    handleMenuPhotoUpload, analyzeMenuPhoto, confirmAIMenu, cancelAIMenu,
    showCopyMenuModal, closeCopyMenuModal, executeCopyMenu,
    loadSalesReport, exportSalesCSV,
    loadMembersTab, searchMembers, filterMembers, openMemberDetail,
    closeMemberDetail, setAdjustType, submitAdjustPoints, toggleBlacklist,
    loadTransactions, toggleLoyalty, loadMemberList,
    loadBookingForStore, loadBookingStoreList,
    loadMembersForStore, toggleMemberLoyalty, searchMemberByPhone, loadMemberStoreList
} from './store.js?v=20260927-linesecure2';

import {
    INDUSTRY_TEMPLATES,
    loadNotifyToken, saveNotifyToken, testNotify, loadLinePushPolicy, saveLinePushPolicy,
    loadReportTokens, createReportToken, revokeReportToken, copyReportLink,
    toggleAnnCheck, publishAnnouncement, loadAnnouncementList,
    toggleAnnouncement, deleteAnnouncement, loadClientList, filterClients,
    showClientModal, closeClientModal, editClient, getClientGPS,
    saveClient, toggleClientActive, loadServiceItemList,
    addServiceItem, deleteServiceItem, initFieldWorkApproval,
    loadFieldWorkApprovals, showFwaDetail, closeFwaDetailModal,
    approveFieldWork, rejectFieldWork, exportFieldWorkCSV,
    showTripMap, closeFwaMapModal,
    loadCompanyList, filterCompanies, showCompanyModal,
    closeCompanyModal, editCompany, saveCompany,
    initSalesTargetPage, stChangeWeek, saveDefaultTarget,
    switchSysTab
} from './settings.js?v=20261225-accountant-report';

// ===== 綁定 window（供 HTML onclick 使用）=====

// auth
window.showPage = showPage;
window.checkAdminPermission = checkAdminPermission;
window.updateAdminInfo = updateAdminInfo;
window.applyRoleVisibility = applyRoleVisibility;
window.applyAdminFeatureVisibility = applyAdminFeatureVisibility;
window.switchFieldSalesAdmin = switchFieldSalesAdmin;
window.renderAdminCompanySwitcher = renderAdminCompanySwitcher;
window.switchCompanyAdmin = switchCompanyAdmin;

// audit
window.loadAuditLogs = loadAuditLogs;
window.exportReport = exportReport;
window.initReportMonth = initReportMonth;

// employees
window.showAddEmployeeModal = showAddEmployeeModal;
window.closeAddEmployeeModal = closeAddEmployeeModal;
window.showJoinQRCode = showJoinQRCode;
window.closeQRModal = closeQRModal;
window.loadEmployeeList = loadEmployeeList;
window.updateEmployeeRoleAdmin = updateEmployeeRoleAdmin;
window.updateEmployeeGpsRelaxed = updateEmployeeGpsRelaxed;
window.searchEmployees = searchEmployees;
window.openSalarySettingModal = openSalarySettingModal;
window.closeSalarySettingModal = closeSalarySettingModal;
window.onSalaryTypeChange = onSalaryTypeChange;
window.saveSalarySetting = saveSalarySetting;
window.openEditEmployeeModal = openEditEmployeeModal;
window.closeEditEmployeeModal = closeEditEmployeeModal;
window.saveEditEmployee = saveEditEmployee;
window.loadDepartmentOptions = loadDepartmentOptions;
window.addNewDepartment = addNewDepartment;
window.showRegisterQRCode = showRegisterQRCode;
window.closeRegisterQrModal = closeRegisterQrModal;
window.downloadRegisterQR = downloadRegisterQR;
window.switchEmployeeTab = switchEmployeeTab;
window.loadPendingEmployees = loadPendingEmployees;
window.approveEmployee = approveEmployee;
window.rejectEmployee = rejectEmployee;
window.loadPendingCount = loadPendingCount;
window.loadUnbindEmployees = loadUnbindEmployees;
window.quickBindLine = quickBindLine;
window.showResignModal = showResignModal;
window.closeResignModal = closeResignModal;
window.confirmResign = confirmResign;
window.restoreEmployee = restoreEmployee;
window.loadResignedEmployees = loadResignedEmployees;
window.loadAllEmployees = loadAllEmployees;

// leave
window.switchApprovalType = switchApprovalType;
window.switchLeaveTab = switchLeaveTab;
window.loadLeaveApprovals = loadLeaveApprovals;
window.approveLeave = approveLeave;
window.openAdminProxyLeaveModal = openAdminProxyLeaveModal;
window.closeAdminProxyLeaveModal = closeAdminProxyLeaveModal;
window.toggleAdminProxyLeaveTimes = toggleAdminProxyLeaveTimes;
window.submitAdminProxyLeave = submitAdminProxyLeave;
window.switchStaffTab = switchStaffTab;
window.adjustMaxLeave = adjustMaxLeave;
window.loadMaxLeaveSetting = loadMaxLeaveSetting;
window.saveMaxLeave = saveMaxLeave;
window.loadSchedulingMode = loadSchedulingMode;
window.selectSchedulingMode = selectSchedulingMode;
window.setFixedPreset = setFixedPreset;
window.applySchedulingModeUI = applySchedulingModeUI;
window.applyShiftTabMode = applyShiftTabMode;
window.saveSchedulingMode = saveSchedulingMode;
window.loadLunchManagers = loadLunchManagers;
window.addLunchManager = addLunchManager;
window.removeLunchManager = removeLunchManager;
window.saveLunchDeadline = saveLunchDeadline;
window.loadLunchDeadline = loadLunchDeadline;
window.saveAttendanceSettings = saveAttendanceSettings;
window.loadAttendanceSettings = loadAttendanceSettings;
window.loadAdminLunchStats = loadAdminLunchStats;
window.openAdminLunchTodayModal = openAdminLunchTodayModal;
window.closeAdminLunchTodayModal = closeAdminLunchTodayModal;
window.submitAdminLunchToday = submitAdminLunchToday;
window.loadStaffOverview = loadStaffOverview;
window.changeLeaveCal = changeLeaveCal;
window.resetLeaveCal = resetLeaveCal;
window.loadLeaveCal = loadLeaveCal;

// schedules
window.changeShiftWeek = changeShiftWeek;
window.resetShiftWeek = resetShiftWeek;
window.loadShiftMgr = loadShiftMgr;
window.cycleShift = cycleShift;
window.saveSchedule = saveSchedule;
window.copyLastWeek = copyLastWeek;
window.switchMakeupTab = switchMakeupTab;
window.loadMakeupApprovals = loadMakeupApprovals;
window.approveMakeupPunch = approveMakeupPunch;
window.batchApproveTodayGpsMakeups = batchApproveTodayGpsMakeups;
window.rejectMakeupPunchPrompt = rejectMakeupPunchPrompt;
window.rejectMakeupPunch = rejectMakeupPunch;
window.switchOtTab = switchOtTab;
window.loadOtApprovals = loadOtApprovals;
window.approveOt = approveOt;
window.rejectOtPrompt = rejectOtPrompt;
window.rejectOt = rejectOt;
window.loadSwapApprovals = loadSwapApprovals;
window.approveSwap = approveSwap;
window.rejectSwap = rejectSwap;
window.loadShiftTypeList = loadShiftTypeList;
window.showAddShiftTypeForm = showAddShiftTypeForm;
window.editShiftTypeById = editShiftTypeById;
window.deleteShiftTypeById = deleteShiftTypeById;
window.saveShiftType = saveShiftType;
window.deleteShiftType = deleteShiftType;
window.loadEmployeeShiftModes = loadEmployeeShiftModes;
window.toggleShiftModeRow = toggleShiftModeRow;
window.saveAllShiftModes = saveAllShiftModes;
window.markShiftChanged = smMarkChanged;
window.smHasUnsavedChanges = smHasUnsavedChanges;

// payroll
window.BONUS_MATRIX = BONUS_MATRIX;
window.loadHybridBonusData = loadHybridBonusData;
window.renderSelectedBonusCard = renderSelectedBonusCard;
window.updatePerformance = updatePerformance;
window.updateAdjustment = updateAdjustment;
window.toggleMatrixRef = toggleMatrixRef;
window.saveAllBonuses = saveAllBonuses;
window.exportBonusCSV = exportBonusCSV;
window.loadPayrollConfig = loadPayrollConfig;
window.savePayrollConfig = savePayrollConfig;
window.initPayrollPage = initPayrollPage;
window.toggleSalarySettingPanel = toggleSalarySettingPanel;
window.loadSalarySettingList = loadSalarySettingList;
window.onBatchSalaryTypeChange = onBatchSalaryTypeChange;
window.onBatchSalaryBaseChange = onBatchSalaryBaseChange;
window.saveAllSalarySettings = saveAllSalarySettings;
window.loadPayrollData = loadPayrollData;
window.renderPayrollView = renderPayrollView;
window.updatePayrollAdjustment = updatePayrollAdjustment;
window.saveAllPayroll = saveAllPayroll;
window.publishPayroll = publishPayroll;
window.exportPayrollExcel = exportPayrollExcel;
window.exportPayrollCSV = exportPayrollCSV;
window.loadInsuranceBrackets = loadInsuranceBrackets;
window.showInsModal = showInsModal;
window.closeInsModal = closeInsModal;
window.editInsBracket = editInsBracket;
window.saveInsBracket = saveInsBracket;
window.deleteInsBracket = deleteInsBracket;
window.updateAllInsRates = updateAllInsRates;
window.switchPayTab = switchPayTab;
window.initAuditPage = initAuditPage;
window.loadAuditData = loadAuditData;
window.clearPayrollState = clearPayrollState;
window.clearSchedulesState = clearSchedulesState;
window.clearLeaveState = clearLeaveState;

// store
window.loadRestaurantList = loadRestaurantList;
window.openRestaurantDetail = openRestaurantDetail;
window.previewStoreOrder = previewStoreOrder;
window.openKDS = openKDS;
window.toggleAcceptOrders = toggleAcceptOrders;
window.switchRestaurantTab = switchRestaurantTab;
window.loadStoreOrders = loadStoreOrders;
window.showOrderDetail = showOrderDetail;
window.closeOrderDetail = closeOrderDetail;
window.updateOrderStatus = updateOrderStatus;
window.toggleOrderSound = toggleOrderSound;
window.showStoreModal = showStoreModal;
window.editStore = editStore;
window.closeStoreModal = closeStoreModal;
window.saveStore = saveStore;
window.uploadStoreImage = uploadStoreImage;
window.clearStoreImage = clearStoreImage;
window.showStoreQR = showStoreQR;
window.closeStoreQR = closeStoreQR;
window.getStoreOrderUrl = getStoreOrderUrl;
window.copyStoreUrl = copyStoreUrl;
window.openStorePreview = openStorePreview;
window.loadMenuCategories = loadMenuCategories;
window.addMenuCategory = addMenuCategory;
window.renameMenuCategory = renameMenuCategory;
window.deleteMenuCategory = deleteMenuCategory;
window.editCategoryTime = editCategoryTime;
window.loadMenuItems = loadMenuItems;
window.showMenuItemForm = showMenuItemForm;
window.editMenuItem = editMenuItem;
window.cancelMenuItemForm = cancelMenuItemForm;
window.toggleMiSection = toggleMiSection;
window.toggleMiPreview = toggleMiPreview;
window.updateOptBadge = updateOptBadge;
window.toggleComboSwitch = toggleComboSwitch;
window.saveMenuItem = saveMenuItem;
window.deleteMenuItem = deleteMenuItem;
window.toggleItemAvail = toggleItemAvail;
window.handleMenuImageUpload = handleMenuImageUpload;
window.OPTION_TEMPLATES = OPTION_TEMPLATES;
window.applyOptionTemplate = applyOptionTemplate;
window.addOptionGroup = addOptionGroup;
window.removeOptionGroup = removeOptionGroup;
window.addOptionChoice = addOptionChoice;
window.removeOptionChoice = removeOptionChoice;
window.toggleOptionType = toggleOptionType;
window.toggleOptionReq = toggleOptionReq;
window.addComboGroup = addComboGroup;
window.removeComboGroup = removeComboGroup;
window.saveBusinessHours = saveBusinessHours;
window.saveLineGroupId = saveLineGroupId;
window.saveLoyaltyConfig = saveLoyaltyConfig;
window.setOrderMode = setOrderMode;
window.saveRdLoyaltyEnabled = saveRdLoyaltyEnabled;
// saveRdPointsPerAmount 已移除
window.generateTableQRCodes = generateTableQRCodes;
window.printTableQRCodes = printTableQRCodes;
window.handleMenuPhotoUpload = handleMenuPhotoUpload;
window.analyzeMenuPhoto = analyzeMenuPhoto;
window.confirmAIMenu = confirmAIMenu;
window.cancelAIMenu = cancelAIMenu;
window.showCopyMenuModal = showCopyMenuModal;
window.closeCopyMenuModal = closeCopyMenuModal;
window.executeCopyMenu = executeCopyMenu;
window.loadSalesReport = loadSalesReport;
window.exportSalesCSV = exportSalesCSV;

// members
window.loadMembersTab = loadMembersTab;
window.searchMembers = searchMembers;
window.filterMembers = filterMembers;
window.openMemberDetail = openMemberDetail;
window.closeMemberDetail = closeMemberDetail;
window.setAdjustType = setAdjustType;
window.submitAdjustPoints = submitAdjustPoints;
window.toggleBlacklist = toggleBlacklist;
window.loadTransactions = loadTransactions;
window.toggleLoyalty = toggleLoyalty;

// booking management (independent page)
// interactive callbacks (selectBookingDate, switchBookingTab, etc.) are window.xxx in store.js
window.loadBookingForStore = loadBookingForStore;
window.loadBookingStoreList = loadBookingStoreList;

// member management (independent page)
window.loadMembersForStore = loadMembersForStore;
window.toggleMemberLoyalty = toggleMemberLoyalty;
window.searchMemberByPhone = searchMemberByPhone;
window.loadMemberStoreList = loadMemberStoreList;

// settings
window.INDUSTRY_TEMPLATES = INDUSTRY_TEMPLATES;
window.loadNotifyToken = loadNotifyToken;
window.saveNotifyToken = saveNotifyToken;
window.testNotify = testNotify;
window.loadLinePushPolicy = loadLinePushPolicy;
window.saveLinePushPolicy = saveLinePushPolicy;
window.loadReportTokens = loadReportTokens;
window.createReportToken = createReportToken;
window.revokeReportToken = revokeReportToken;
window.copyReportLink = copyReportLink;
window.toggleAnnCheck = toggleAnnCheck;
window.publishAnnouncement = publishAnnouncement;
window.loadAnnouncementList = loadAnnouncementList;
window.toggleAnnouncement = toggleAnnouncement;
window.deleteAnnouncement = deleteAnnouncement;
window.loadClientList = loadClientList;
window.filterClients = filterClients;
window.showClientModal = showClientModal;
window.closeClientModal = closeClientModal;
window.editClient = editClient;
window.getClientGPS = getClientGPS;
window.saveClient = saveClient;
window.toggleClientActive = toggleClientActive;
window.loadServiceItemList = loadServiceItemList;
window.addServiceItem = addServiceItem;
window.deleteServiceItem = deleteServiceItem;
window.initFieldWorkApproval = initFieldWorkApproval;
window.loadFieldWorkApprovals = loadFieldWorkApprovals;
window.showFwaDetail = showFwaDetail;
window.closeFwaDetailModal = closeFwaDetailModal;
window.approveFieldWork = approveFieldWork;
window.rejectFieldWork = rejectFieldWork;
window.exportFieldWorkCSV = exportFieldWorkCSV;
window.showTripMap = showTripMap;
window.closeFwaMapModal = closeFwaMapModal;
window.loadCompanyList = loadCompanyList;
window.filterCompanies = filterCompanies;
window.showCompanyModal = showCompanyModal;
window.closeCompanyModal = closeCompanyModal;
window.editCompany = editCompany;
window.saveCompany = saveCompany;
window.initSalesTargetPage = initSalesTargetPage;
window.stChangeWeek = stChangeWeek;
window.saveDefaultTarget = saveDefaultTarget;
window.switchSysTab = switchSysTab;

// ===== 全域事件 =====

// 點擊背景關閉 Modal
document.addEventListener('click', function(event) {
    if (event.target.classList.contains('modal')) {
        event.target.style.display = 'none';
    }
});

// 初始化員工表單提交
initEmployeeFormHandler();

// ===== 頁面載入 =====
window.addEventListener('load', async () => {
    if (typeof initializeLiff === 'undefined') {
        console.error('common.js 未正確載入');
        return;
    }
    checkAdminPermission();
});
